--!strict
-- Native Tern blocks for Huskyline.
-- `agents` is a real native block drawn in Tern's own UI face, colours and themes from the running server's data.
-- The other views are files in `panes`; see `panes/guide.md` to change one.

local ui = tern.ui
local panes = require("./panes/shell")

local PORT = tern.getenv("HUSKYLINE_PORT") or "4727"
local BASE = `http://127.0.0.1:{PORT}`
local FAST_POLL_MS = 4000
local SLOW_POLL_MS = 30000
local STALE_AFTER_MS = 30000
local FETCH_TIMEOUT_MS = 15000
local NARROW_COLS = 80
local RECENT_FAILED_MS = 4 * 3_600_000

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

-- ---------------------------------------------------------------------------
-- Native Agents block (`huskyline.agents`)
-- ---------------------------------------------------------------------------

type AgentRow = {
	id: string,
	kind: string?,
	plain: boolean?,
	name: string,
	project: string?,
	goal: string?,
	state: string,
	stuck: boolean?,
	doing: string?,
	question: string?,
	model: string?,
	maker: string?,
	workedMs: number?,
	tokens: number?,
	listCost: number?,
	minutes: number?,
	startedAt: number?,
	lastAt: number?,
}

type AgentsResponse = {
	now: number?,
	leadOpen: boolean?,
	agents: { AgentRow }?,
	totals: { { maker: string, agents: number, tokens: number? } }?,
}

type ViewItem = {
	kind: string,
	text: string,
}

type AgentViewData = {
	generation: number?,
	start: number?,
	total: number?,
	task: string?,
	background: string?,
	report: string?,
	items: { ViewItem }?,
}

type StateMeta = {
	label: string,
	tone: string,
	dot: string,
	rank: number,
	active: boolean,
	needs: boolean,
	stuck: boolean,
	failed: boolean,
}

type AgentsState = {
	pane: number,
	loading: boolean,
	fetching: boolean,
	error: string?,
	data: AgentsResponse?,
	filter: string,
	selected: string?,
	detail_open: boolean,
	open_done: { [string]: boolean },
	view_for: string?,
	view_loading: boolean,
	view_error: string?,
	view_data: AgentViewData?,
	view_generation: number?,
	view_total: number,
	last_good_at: number?,
	poll_interval: number,
	closed: boolean,
	timer: any?,
	poll_now: (() -> ())?,
	stop: (() -> ())?,
	on_visibility: ((boolean) -> ())?,
}

type BlockInstance = {
	state: AgentsState,
	on_visibility: (boolean) -> (),
}

type VisibilityReport = {
	visible: { [number]: boolean },
	hidden: { [number]: boolean },
}

local instances: { [number]: BlockInstance } = {}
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
	for pane, inst in instances do
		inst.on_visibility(is_visible(pane))
	end
	panes.windows_changed()
	return { ok = true }
end)

panes.define(is_visible)

local function post_json(path: string, body: any, cb: (any?, string?) -> ())
	tern.fetch(`{BASE}{path}`, {
		method = "POST",
		headers = { ["content-type"] = "application/json" },
		body = tern.json.encode(body),
		timeout_ms = FETCH_TIMEOUT_MS,
	}, function(res)
		if res.error then
			cb(nil, res.error)
			return
		end
		local ok, parsed = pcall(tern.json.decode, res.body or "")
		if res.status ~= 200 then
			local msg = if ok and type(parsed) == "table" and parsed.error
				then tostring(parsed.error)
				else `Server returned HTTP {res.status}`
			cb(nil, msg)
			return
		end
		if not ok then
			cb(nil, "Invalid JSON from Huskyline server")
			return
		end
		cb(parsed, nil)
	end)
end

local function clip(text: string, max_len: number): string
	local clean = string.gsub(text, "%s+", " ")
	clean = string.match(clean, "^%s*(.-)%s*$") or ""
	if #clean <= max_len then
		return clean
	end
	return string.sub(clean, 1, max_len - 1) .. "…"
end

--- Escape image syntax so Tern's `md` renderer never fetches external URLs from agent text.
local function safe_md(text: string): string
	local s = string.gsub(text, "!%[", "!\\[")
	s = string.gsub(s, "<([Ii][Mm][Gg]%f[%s/>])", "&lt;%1")
	return s
end

local function format_minutes(minutes: number): string
	if minutes < 60 then
		return `{minutes}m`
	end
	if minutes < 1440 then
		local h = math.floor(minutes / 60)
		local m = minutes % 60
		return if m > 0 then `{h}h {m}m` else `{h}h`
	end
	return `{math.floor(minutes / 1440)}d`
end

local function format_duration(ms: number?): string?
	if not ms or ms <= 0 then
		return nil
	end
	if ms < 60_000 then
		return `{math.max(1, math.floor(ms / 1000 + 0.5))}s`
	end
	return format_minutes(math.floor(ms / 60_000 + 0.5))
end

local function format_ago(at: number?, now_ms: number?): string?
	if not at or not now_ms then
		return nil
	end
	local mins = math.max(0, math.floor((now_ms - at) / 60_000 + 0.5))
	if mins < 1 then
		return "just now"
	end
	return `{format_minutes(mins)} ago`
end

local function format_tokens(n: number?): string?
	if not n or n <= 0 then
		return nil
	end
	if n >= 100_000_000 then
		return `{math.floor(n / 1_000_000 + 0.5)}M tok`
	end
	if n >= 1_000_000 then
		local s = string.format("%.1f", n / 1_000_000)
		s = string.gsub(s, "%.0$", "")
		return `{s}M tok`
	end
	if n >= 10_000 then
		return `{math.floor(n / 1_000 + 0.5)}k tok`
	end
	if n >= 1_000 then
		local s = string.format("%.1f", n / 1_000)
		s = string.gsub(s, "%.0$", "")
		return `{s}k tok`
	end
	return `{math.floor(n + 0.5)} tok`
end

local function state_meta(a: AgentRow): StateMeta
	if a.state == "waiting" then
		return { label = "Needs you", tone = "warning", dot = "warning", rank = 1, active = true, needs = true, stuck = false, failed = false }
	end
	if a.stuck then
		return { label = "Stuck", tone = "warning", dot = "warning", rank = 2, active = true, needs = false, stuck = true, failed = false }
	end
	if a.state == "failed" then
		return { label = "Failed", tone = "error", dot = "error", rank = 3, active = false, needs = false, stuck = false, failed = true }
	end
	if a.state == "asked" then
		return { label = "Asked lead", tone = "info", dot = "info", rank = 4, active = true, needs = false, stuck = false, failed = false }
	end
	if a.state == "reviewing" then
		return { label = "Reviewing", tone = "info", dot = "info", rank = 5, active = true, needs = false, stuck = false, failed = false }
	end
	if a.state == "working" then
		return { label = "Working", tone = "accent", dot = "accent", rank = 6, active = true, needs = false, stuck = false, failed = false }
	end
	if a.state == "finished" then
		return { label = "Done", tone = "muted", dot = "success", rank = 7, active = false, needs = false, stuck = false, failed = false }
	end
	return { label = "Idle", tone = "muted", dot = "muted", rank = 8, active = false, needs = false, stuck = false, failed = false }
end

local function project_group(project: string?): string
	if not project or project == "" or project == "Huskyline" or project == "Other" then
		return "Tools"
	end
	return project
end

local PROJECT_ORDER: { [string]: number } = {
	Tools = 99,
}

local function project_rank(name: string): number
	return PROJECT_ORDER[name] or 50
end

local function one_line(a: AgentRow): string
	local text = a.question or a.doing or a.goal or ""
	return clip(text, 120)
end

local function totals_summary(data: AgentsResponse?): string?
	if not data or type(data.totals) ~= "table" or #data.totals == 0 then
		return nil
	end
	local parts: { string } = {}
	for _, entry in data.totals do
		if type(entry) == "table" and type(entry.maker) == "string" and type(entry.agents) == "number" then
			local count = if entry.agents == 1 then "1 agent" else `{entry.agents} agents`
			local tok = format_tokens(entry.tokens)
			table.insert(parts, if tok then `{entry.maker}: {count}, {tok}` else `{entry.maker}: {count}`)
		end
	end
	if #parts == 0 then
		return nil
	end
	return "Last 24h, listed here · " .. table.concat(parts, " · ")
end

local function detail_summary(a: AgentRow, now_ms: number?): string
	local parts: { string } = {}
	if a.model and a.model ~= "" then
		table.insert(parts, a.model)
	end
	local dur = format_duration(a.workedMs)
	if dur then
		table.insert(parts, dur)
	elseif a.kind == "job" and a.minutes then
		table.insert(parts, if a.minutes < 1 then "<1m" else format_minutes(a.minutes))
	else
		local ago = format_ago(a.lastAt, now_ms)
		if ago then
			table.insert(parts, ago)
		end
	end
	local tok = format_tokens(a.tokens)
	if tok then
		table.insert(parts, tok)
	end
	return table.concat(parts, " · ")
end

type ProjectGroup = {
	name: string,
	shown: { AgentRow },
	folded: { AgentRow },
	active: number,
	needs: number,
	stuck: number,
	failed: number,
	finished_count: number,
	old_failed_count: number,
}

local function is_recent_failed(a: AgentRow, now_ms: number?): boolean
	return a.state == "failed" and (not now_ms or not a.lastAt or (now_ms - a.lastAt) < RECENT_FAILED_MS)
end

local function is_folded(a: AgentRow, now_ms: number?): boolean
	return a.state == "finished" or (a.state == "failed" and not is_recent_failed(a, now_ms))
end

local function is_working(a: AgentRow): boolean
	return not a.stuck and (a.state == "working" or a.state == "asked" or a.state == "reviewing")
end

local function folded_label(finished_count: number, old_failed_count: number): string
	local parts: { string } = {}
	if finished_count > 0 then
		table.insert(parts, `{finished_count} finished today`)
	end
	if old_failed_count > 0 then
		table.insert(parts, `{old_failed_count} older failed`)
	end
	return table.concat(parts, " · ")
end

local function listed_agents(data: AgentsResponse?): ({ AgentRow }, boolean)
	local out: { AgentRow } = {}
	local lead_idle = false
	if not data or type(data.agents) ~= "table" then
		return out, false
	end
	for _, a in data.agents do
		if a.kind == "lead" and a.state == "idle" then
			lead_idle = true
		else
			table.insert(out, a)
		end
	end
	return out, lead_idle
end

local function matches_filter(a: AgentRow, filter: string, now_ms: number?): boolean
	if filter == "active" then
		return not is_folded(a, now_ms)
	end
	if filter == "needs" then
		return state_meta(a).needs
	end
	return true
end

local function group_agents(agents: { AgentRow }, filter: string, now_ms: number?, open_done: { [string]: boolean }?): ({ ProjectGroup }, { AgentRow })
	local by_name: { [string]: ProjectGroup } = {}
	local group_list: { ProjectGroup } = {}
	for _, a in agents do
		if matches_filter(a, filter, now_ms) then
			local gname = project_group(a.project)
			local g = by_name[gname]
			if not g then
				g = {
					name = gname,
					shown = {},
					folded = {},
					active = 0,
					needs = 0,
					stuck = 0,
					failed = 0,
					finished_count = 0,
					old_failed_count = 0,
				}
				by_name[gname] = g
				table.insert(group_list, g)
			end
			local m = state_meta(a)
			if is_folded(a, now_ms) then
				table.insert(g.folded, a)
				if a.state == "finished" then
					g.finished_count += 1
				else
					g.old_failed_count += 1
				end
			else
				table.insert(g.shown, a)
				if m.active then
					g.active += 1
				end
				if m.needs then
					g.needs += 1
				end
				if m.stuck then
					g.stuck += 1
				end
				if m.failed then
					g.failed += 1
				end
			end
		end
	end
	table.sort(group_list, function(x, y)
		local rx, ry = project_rank(x.name), project_rank(y.name)
		if rx ~= ry then
			return rx < ry
		end
		return x.name < y.name
	end)
	local flat: { AgentRow } = {}
	for _, g in group_list do
		table.sort(g.shown, function(x, y)
			local mx, my = state_meta(x), state_meta(y)
			if mx.rank ~= my.rank then
				return mx.rank < my.rank
			end
			return (x.lastAt or 0) > (y.lastAt or 0)
		end)
		table.sort(g.folded, function(x, y)
			return (x.lastAt or 0) > (y.lastAt or 0)
		end)
		for _, a in g.shown do
			table.insert(flat, a)
		end
		if open_done and open_done[g.name] then
			for _, a in g.folded do
				table.insert(flat, a)
			end
		end
	end
	return group_list, flat
end

local function find_agent(agents: { AgentRow }, id: string?): AgentRow?
	if not id then
		return nil
	end
	for _, a in agents do
		if a.id == id then
			return a
		end
	end
	return nil
end

local function fetch_agent_view(state: AgentsState, cx: any, id: string)
	if state.closed or not pane_running(cx.pane) then
		return
	end
	if state.view_for ~= id then
		state.view_for = id
		state.view_data = nil
		state.view_error = nil
		state.view_generation = nil
		state.view_total = 0
		state.view_loading = true
	end
	local req: { [string]: any } = { id = id, since = state.view_total }
	if state.view_generation ~= nil then
		req.generation = state.view_generation
	end
	post_json("/api/agentView", req, function(res, err)
		if state.closed or not pane_running(cx.pane) or state.selected ~= id then
			return
		end
		state.view_loading = false
		if err then
			state.view_error = err
		elseif type(res) == "table" then
			state.view_error = nil
			local incoming: { ViewItem } = if type(res.items) == "table" then res.items else {}
			if state.view_data and res.generation ~= nil and res.generation == state.view_generation then
				if type(res.start) == "number" and res.start >= state.view_total then
					local merged = state.view_data.items or {}
					for _, item in incoming do
						table.insert(merged, item)
					end
					if #merged > 200 then
						local trimmed: { ViewItem } = {}
						for i = #merged - 199, #merged do
							table.insert(trimmed, merged[i])
						end
						merged = trimmed
					end
					state.view_data.items = merged
					state.view_data.report = res.report
					state.view_data.total = res.total
					if type(res.total) == "number" then
						state.view_total = res.total
					end
				end
			else
				state.view_data = res
				state.view_generation = res.generation
				if type(res.total) == "number" then
					state.view_total = res.total
				end
			end
		end
		cx:render()
	end)
end

local function show_agent_in_omp(state: AgentsState, cx: any, id: string)
	post_json("/api/agentShow", { id = id }, function(res, err)
		if state.closed or not pane_running(cx.pane) then
			return
		end
		if err then
			cx:toast("error", "Could not open agent", err)
		else
			local msg = if type(res) == "table" and res.opened then tostring(res.opened) else "Opened in omp"
			cx:toast("info", msg)
		end
	end)
end

local function build_last_words(state: AgentsState, agent: AgentRow): { any }
	if agent.plain then
		return {
			ui.text({ ui.span(agent.goal or agent.doing or "Run by the lead chat itself.", "muted") }),
		}
	end
	if state.view_loading and not state.view_data then
		return { ui.node("shimmer", { text = "Loading last words…" }) }
	end
	if state.view_error then
		return { ui.text({ ui.span(state.view_error, "error") }) }
	end
	local vd = state.view_data
	if not vd then
		return { ui.text({ ui.span("Waiting for conversation…", "muted") }) }
	end
	local nodes: { any } = {}
	if type(vd.report) == "string" and vd.report ~= "" then
		table.insert(nodes, ui.text({ ui.span("Final report", "muted strong") }))
		table.insert(nodes, ui.md(safe_md(vd.report), { run = false }))
		return nodes
	end
	local items = vd.items or {}
	local spoken: { ViewItem } = {}
	local trailing_steps: { string } = {}
	local last_spoken_idx = 0
	for i, item in items do
		if item.kind ~= "did" and item.text and item.text ~= "" then
			last_spoken_idx = i
			table.insert(spoken, item)
		end
	end
	for i = last_spoken_idx + 1, #items do
		local item = items[i]
		if item.kind == "did" and item.text and item.text ~= "" then
			table.insert(trailing_steps, item.text)
		end
	end
	if #spoken > 0 then
		local start_idx = math.max(1, #spoken - 1)
		for i = start_idx, #spoken do
			local item = spoken[i]
			local who = if item.kind == "told"
				then "Told the lead"
				elseif item.kind == "asked" then "Asked"
				elseif item.kind == "heard" then "Message"
				else "Last words"
			table.insert(nodes, ui.text({ ui.span(who, "muted strong") }))
			table.insert(nodes, ui.md(safe_md(item.text), { run = false }))
		end
	end
	if #trailing_steps > 0 then
		table.insert(nodes, ui.text({ ui.span("Recent steps", "muted strong") }))
		local step_start = math.max(1, #trailing_steps - 4)
		local step_lines: { any } = {}
		for i = step_start, #trailing_steps do
			table.insert(step_lines, ui.text({ ui.span("· " .. clip(trailing_steps[i], 100), "muted") }))
		end
		table.insert(nodes, ui.lines(step_lines))
	end
	if #nodes == 0 then
		table.insert(nodes, ui.text({ ui.span("No messages yet.", "muted") }))
	end
	return nodes
end

local function build_detail_card(state: AgentsState, agent: AgentRow, card_id: string, narrow: boolean): any
	local m = state_meta(agent)
	local now_ms = state.data and state.data.now
	local end_buttons: { any } = {}
	if not agent.plain then
		table.insert(end_buttons, ui.button("Show in omp", {
			key = "show",
			icon = "open",
			variant = "primary",
			size = "sm",
			keys = { "o" },
			actions = { click = "show" },
		}))
	end
	if not narrow then
		table.insert(end_buttons, ui.button("", {
			key = "close",
			icon = "x",
			variant = "quiet",
			size = "sm",
			title = "Close detail",
			actions = { click = "back" },
		}))
	end

	local facts: { { any } } = {
		{ "State", ui.span(m.label, m.tone) },
		{ "Project", project_group(agent.project) },
	}
	if agent.model and agent.model ~= "" then
		table.insert(facts, { "Model", ui.span(agent.model, "mono") })
	end
	local dur = format_duration(agent.workedMs)
	if dur then
		table.insert(facts, { "Worked", ui.span(dur, "mono") })
	end
	local ago = format_ago(agent.lastAt, now_ms)
	if ago then
		table.insert(facts, { "Active", ui.span(ago, "mono") })
	end
	local tok = format_tokens(agent.tokens)
	if tok then
		table.insert(facts, { "Tokens", ui.span(tok, "mono") })
	end

	local body: { any } = {
		ui.node("row", { key = "end", gap = "xs" }, end_buttons),
	}
	local doing = one_line(agent)
	if doing ~= "" then
		table.insert(body, ui.text({ ui.span(doing) }))
	end
	local facts_node = ui.kv(facts)
	local fp: { [string]: any } = facts_node.p or {}
	fp.layout = "inline"
	facts_node.p = fp
	table.insert(body, facts_node)
	table.insert(body, ui.rule())
	for _, n in build_last_words(state, agent) do
		table.insert(body, n)
	end

	local card_props: { [string]: any } = {
		key = "detail",
		meta = if narrow then nil else `{m.label} · {project_group(agent.project)}`,
		tone = if m.tone == "error" or m.tone == "warning" then m.tone else nil,
		["end"] = `{card_id}.end`,
	}
	if not narrow then
		card_props.min = { w = "40ch" }
		card_props.max = { w = "54ch" }
	end
	return ui.card(agent.name, body, card_props)
end

local function build_agent_rows(list: { AgentRow }, state: AgentsState, narrow: boolean, key: string): any
	local now_ms = state.data and state.data.now
	if narrow then
		local rows: { any } = {}
		for _, a in list do
			local m = state_meta(a)
			local is_sel = state.selected == a.id
			local det = detail_summary(a, now_ms)
			local line_doing = one_line(a)
			local row_children: { any } = {
				ui.node("row", { gap = "sm", justify = "between", align = "center" }, {
					ui.node("row", { gap = "xs", align = "center" }, {
						ui.node("icon", {
							name = if m.label == "Done"
								then "check"
								elseif m.label == "Failed" then "x-circle"
								elseif m.needs or m.stuck then "warn"
								else "activity",
							tone = m.dot,
						}),
						ui.text({ ui.span(a.name, if is_sel then "strong accent" else "strong") }),
					}),
					ui.badge(m.label, m.tone),
				}),
			}
			if line_doing ~= "" then
				table.insert(row_children, ui.text({ ui.span(clip(line_doing, 86), if m.active then "" else "muted") }))
			end
			if det ~= "" then
				table.insert(row_children, ui.text({ ui.span(det, "muted mono") }))
			end
			table.insert(rows, ui.node("col", {
				key = "r." .. a.id,
				gap = "xs",
				actions = { click = "pick=" .. a.id },
			}, row_children))
		end
		return ui.node("col", { key = key, gap = "md" }, rows)
	end
	local cols = {
		{ id = "name", head = "Agent", priority = 10 },
		{ id = "state", head = "State", priority = 9 },
		{ id = "doing", head = "Doing", grow = 1, priority = 7 },
		{ id = "details", head = "Details", align = "end", mono = true, priority = 8 },
	}
	local rows = {}
	for i, a in list do
		local m = state_meta(a)
		rows[i] = {
			id = a.id,
			cells = {
				{ text = { ui.span(a.name, "strong") }, dot = m.dot },
				{ badge = { text = m.label, tone = m.tone } },
				{ text = { ui.span(one_line(a), if m.active then "" else "muted") } },
				{ text = { ui.span(detail_summary(a, now_ms), "muted") } },
			},
		}
	end
	local tbl = ui.table(cols, rows, {
		selectable = true,
		selected = state.selected,
	})
	local tp: { [string]: any } = tbl.p or {}
	tp.key = key
	tbl.p = tp
	return tbl
end

local function build_group_section(g: ProjectGroup, state: AgentsState, narrow: boolean): any
	local head_spans: { any } = { ui.span(g.name, "strong") }
	if #g.shown > 0 then
		table.insert(head_spans, ui.span(`  {#g.shown}`, "muted"))
	end
	if g.needs > 0 then
		table.insert(head_spans, ui.span(`  · {g.needs} needs you`, "warning"))
	end
	if g.stuck > 0 then
		table.insert(head_spans, ui.span(`  · {g.stuck} stuck`, "warning"))
	end
	if g.failed > 0 then
		table.insert(head_spans, ui.span(`  · {g.failed} failed`, "error"))
	end

	local children: { any } = {}
	if #g.shown > 0 then
		table.insert(children, build_agent_rows(g.shown, state, narrow, "shown"))
	end
	if #g.folded > 0 then
		local fold_sec = ui.section(
			{ ui.span(folded_label(g.finished_count, g.old_failed_count), "muted") },
			{ build_agent_rows(g.folded, state, narrow, "folded") }
		)
		local fp: { [string]: any } = fold_sec.p or {}
		fp.key = "done." .. g.name
		fp.collapsible = true
		fp.collapsed = not state.open_done[g.name]
		fold_sec.p = fp
		table.insert(children, fold_sec)
	end

	local sec = ui.section(head_spans, children)
	local sp: { [string]: any } = sec.p or {}
	sp.key = "grp." .. g.name
	sp.collapsible = true
	sec.p = sp
	return sec
end

local agents_block: BlockDef<AgentsState> = {
	font = "sans",

	init = function(cx, _args, saved)
		local state: AgentsState = {
			pane = cx.pane,
			loading = true,
			fetching = false,
			error = nil,
			data = nil,
			filter = if type(saved) == "table" and type(saved.filter) == "string" then saved.filter else "all",
			selected = if type(saved) == "table" and type(saved.selected) == "string" then saved.selected else nil,
			detail_open = false,
			open_done = {},
			view_for = nil,
			view_loading = false,
			view_error = nil,
			view_data = nil,
			view_generation = nil,
			view_total = 0,
			last_good_at = nil,
			poll_interval = FAST_POLL_MS,
			closed = false,
			timer = nil,
		}

		local function cancel_timer()
			if state.timer then
				state.timer:cancel()
				state.timer = nil
			end
		end

		local schedule: () -> ()

		local function poll()
			if state.closed or not pane_running(cx.pane) then
				cancel_timer()
				return
			end
			if state.fetching then
				return
			end
			cancel_timer()
			state.fetching = true
			post_json("/api/agents", {}, function(res, err)
				state.fetching = false
				if state.closed or not pane_running(cx.pane) then
					return
				end
				state.loading = false
				if err then
					state.error = err
				else
					state.error = nil
					state.data = res
					state.last_good_at = tern.now()
					local all = listed_agents(res)
					local sel_agent = find_agent(all, state.selected)
					if state.selected and not sel_agent then
						state.selected = nil
						state.detail_open = false
						state.view_for = nil
						state.view_data = nil
						state.view_error = nil
						state.view_generation = nil
						state.view_total = 0
					elseif sel_agent and not sel_agent.plain then
						fetch_agent_view(state, cx, sel_agent.id)
					end
				end
				cx:render()
				schedule()
			end)
		end

		schedule = function()
			cancel_timer()
			if state.closed or not pane_running(cx.pane) then
				return
			end
			local interval = if is_visible(cx.pane) then FAST_POLL_MS else SLOW_POLL_MS
			state.poll_interval = interval
			state.timer = tern.timer(interval, function()
				state.timer = nil
				poll()
			end)
		end

		local function on_visibility(visible: boolean)
			if state.closed or not pane_running(cx.pane) then
				cancel_timer()
				return
			end
			if visible and state.poll_interval ~= FAST_POLL_MS then
				state.poll_interval = FAST_POLL_MS
				if not state.fetching then
					poll()
				end
			elseif not visible and state.poll_interval ~= SLOW_POLL_MS then
				state.poll_interval = SLOW_POLL_MS
				if not state.fetching then
					schedule()
				end
			elseif not state.timer and not state.fetching then
				schedule()
			end
		end

		state.poll_now = poll
		state.stop = cancel_timer
		state.on_visibility = on_visibility

		instances[cx.pane] = {
			state = state,
			on_visibility = on_visibility,
		}

		poll()
		return state
	end,

	unmount = function(state, cx)
		state.closed = true
		if state.stop then
			state.stop()
		end
		instances[cx.pane] = nil
	end,

	title = function(state)
		local all = listed_agents(state.data)
		local working = 0
		local needs = 0
		for _, a in all do
			if a.state == "waiting" then
				needs += 1
			elseif is_working(a) then
				working += 1
			end
		end
		if working > 0 and needs > 0 then
			return `Agents ({working} working · {needs} needs you)`
		end
		if needs > 0 then
			return `Agents ({needs} needs you)`
		end
		if working > 0 then
			return `Agents ({working})`
		end
		return "Agents"
	end,

	view = function(state, cx)
		local narrow = cx.cols < NARROW_COLS
		local tight = cx.cols < 48
		local now_ms = state.data and state.data.now
		local all, lead_idle = listed_agents(state.data)
		local active_count = 0
		local shown_count = 0
		local needs_count = 0
		local stuck_count = 0
		local failed_count = 0
		for _, a in all do
			local m = state_meta(a)
			if not is_folded(a, now_ms) then
				shown_count += 1
			end
			if m.active then
				active_count += 1
			end
			if m.needs then
				needs_count += 1
			end
			if m.stuck then
				stuck_count += 1
			end
			if is_recent_failed(a, now_ms) then
				failed_count += 1
			end
		end

		local meta_parts: { string } = {}
		if state.data then
			if active_count > 0 then
				table.insert(meta_parts, `{active_count} active`)
			end
			if needs_count > 0 then
				table.insert(meta_parts, `{needs_count} needs you`)
			end
			if stuck_count > 0 then
				table.insert(meta_parts, `{stuck_count} stuck`)
			end
			if failed_count > 0 then
				table.insert(meta_parts, `{failed_count} failed`)
			end
			if not state.data.leadOpen then
				table.insert(meta_parts, "no lead chat open")
			elseif lead_idle and active_count == 0 then
				table.insert(meta_parts, "lead chat idle")
			end
		elseif state.loading then
			table.insert(meta_parts, "connecting…")
		elseif state.error then
			table.insert(meta_parts, "server unreachable")
		end

		local head_spans: { any } = { ui.span("Agents", "title") }
		if #meta_parts > 0 then
			table.insert(head_spans, ui.span("  " .. table.concat(meta_parts, " · "), "muted"))
		end
		if state.last_good_at then
			local age_ms = tern.now() - state.last_good_at
			if age_ms >= STALE_AFTER_MS then
				local age_text = format_duration(age_ms) or "30s"
				table.insert(head_spans, ui.span(`  · updated {age_text} ago`, "warning"))
			end
		end

		local head_row = ui.node("row", { key = "head", justify = "between", align = "center", gap = "sm" }, {
			ui.text(head_spans),
			ui.button(if tight then "" else "Refresh", {
				key = "refresh",
				icon = "repeat",
				variant = "quiet",
				size = "sm",
				title = "Refresh agents",
				keys = if tight then nil else { "r" },
				actions = { click = "refresh" },
			}),
		})

		local main_children: { any } = { head_row }

		if state.loading and not state.data and not state.error then
			table.insert(main_children, ui.node("col", { key = "body", gap = "sm" }, {
				ui.node("shimmer", { text = "Reading agents…" }),
				ui.node("skeleton", { shape = "rows", rows = 5 }),
			}))
		elseif state.error and #all == 0 then
			table.insert(main_children, ui.card("Huskyline server is not reachable", {
				ui.button("Retry", {
					key = "end",
					icon = "repeat",
					size = "sm",
					keys = { "r" },
					actions = { click = "refresh" },
				}),
				ui.text({ ui.span(`Start Huskyline or check that the server is running on port {PORT}.`, "muted") }),
				ui.code(state.error),
			}, {
				key = "body",
				icon = "server",
				tone = "error",
				["end"] = "main.body.end",
			}))
		else
			if state.error then
				table.insert(main_children, ui.node("empty", {
					key = "banner",
					variant = "inline",
					frame = true,
					tone = "error",
					title = "Server unreachable",
					text = clip(state.error, 90),
				}, {
					ui.button("Retry", { variant = "quiet", size = "sm", keys = { "r" }, actions = { click = "refresh" } }),
				}))
			end

			local sel_agent = find_agent(all, state.selected)
			if narrow and state.detail_open and sel_agent then
				table.insert(main_children, ui.node("col", { key = "body", gap = "sm" }, {
					ui.node("row", { key = "nav", align = "center" }, {
						ui.button("Agents", {
							key = "back",
							icon = "arrow-left",
							variant = "quiet",
							size = "sm",
							keys = { "esc" },
							actions = { click = "back" },
						}),
					}),
					build_detail_card(state, sel_agent, "main.body.detail", true),
				}))
			elseif #all == 0 then
				local empty_text = if state.data and state.data.leadOpen
					then "Nothing is running right now. Start work in the lead chat and agents will appear here."
					else "No lead chat is open. Open Lead chat to start work."
				table.insert(main_children, ui.node("empty", {
					key = "body",
					grow = 1,
					icon = "inbox",
					title = "No agents right now",
					text = empty_text,
				}, {
					ui.button("Refresh", { icon = "repeat", size = "sm", keys = { "r" }, actions = { click = "refresh" } }),
				}))
			else
				local totals_line = totals_summary(state.data)
				local filter_bar = ui.node("tabs", {
					key = "filter",
					variant = "segmented",
					active = state.filter,
					items = {
						{ id = "all", label = `All {#all}` },
						{ id = "active", label = `Now {shown_count}` },
						{ id = "needs", label = if tight then `Needs {needs_count}` else `Needs you {needs_count}` },
					},
				})
				local bar_children: { any } = { filter_bar }
				if totals_line and not narrow then
					table.insert(bar_children, ui.text({ ui.span(totals_line, "muted mono") }))
				end
				table.insert(main_children, ui.node("row", { key = "bar", justify = "between", align = "center", gap = "sm", wrap = true }, bar_children))
				if totals_line and narrow then
					table.insert(main_children, ui.text({ ui.span(totals_line, "muted mono") }))
				end

				local groups = group_agents(all, state.filter, now_ms, state.open_done)
				if #groups == 0 then
					table.insert(main_children, ui.node("empty", {
						key = "body",
						variant = "inline",
						frame = true,
						icon = "search",
						text = "No agents match this filter.",
					}, {
						ui.button("Show all", { variant = "quiet", size = "sm", keys = { "esc" }, actions = { click = "filter=all" } }),
					}))
				else
					local section_nodes: { any } = {}
					for _, g in groups do
						table.insert(section_nodes, build_group_section(g, state, narrow))
					end
					if not narrow and sel_agent then
						table.insert(main_children, ui.node("row", { key = "body", gap = "lg", align = "start" }, {
							ui.node("col", { key = "list", gap = "md", grow = 1, basis = 0 }, section_nodes),
							build_detail_card(state, sel_agent, "main.body.detail", false),
						}))
					else
						table.insert(main_children, ui.node("col", { key = "body", gap = "md" }, section_nodes))
					end
				end
			end
		end

		local legend_spans: { any } = {
			ui.span("↑↓", "key"),
			ui.span(" select  ", "muted"),
			ui.span("⏎", "key"),
			ui.span(" detail  ", "muted"),
			ui.span("o", "key"),
			ui.span(" show in omp  ", "muted"),
			ui.span("r", "key"),
			ui.span(" refresh", "muted"),
		}
		if state.selected or state.filter ~= "all" then
			table.insert(legend_spans, ui.span("  ", "muted"))
			table.insert(legend_spans, ui.span("esc", "key"))
			table.insert(legend_spans, ui.span(" back", "muted"))
		end

		return {
			main = ui.node("col", { gap = "md" }, main_children),
			dock = ui.col({ ui.text(legend_spans) }),
		}
	end,

	event = function(state, ev, cx)
		local function select_agent(id: string, open_detail: boolean)
			state.selected = id
			if open_detail then
				state.detail_open = true
			end
			local all = listed_agents(state.data)
			local agent = find_agent(all, id)
			if agent and not agent.plain then
				fetch_agent_view(state, cx, id)
			else
				state.view_for = id
				state.view_data = nil
				state.view_error = nil
				state.view_generation = nil
				state.view_total = 0
				state.view_loading = false
			end
		end

		if ev.ev == "toggle" then
			local tkey = if type(ev.key) == "string" then ev.key else string.match(tostring(ev.id or ""), "(done%.[^%.]+)$")
			if tkey and string.sub(tkey, 1, 5) == "done." then
				local gname = string.sub(tkey, 6)
				state.open_done[gname] = ev.collapsed == false
			end
		elseif ev.ev == "select" then
			if ev.id == "main.bar.filter" and type(ev.item) == "string" then
				state.filter = ev.item
			elseif type(ev.item) == "string" then
				select_agent(ev.item, true)
			end
		elseif ev.ev == "activate" and type(ev.item) == "string" then
			select_agent(ev.item, true)
		elseif ev.ev == "action" then
			if ev.act == "refresh" then
				state.error = nil
				if not state.data then
					state.loading = true
				end
				if state.poll_now then
					state.poll_now()
				end
			elseif ev.act == "pick" and type(ev.value) == "string" then
				select_agent(ev.value, true)
			elseif ev.act == "back" then
				if cx.cols >= NARROW_COLS then
					state.detail_open = false
					state.selected = nil
				elseif state.detail_open then
					state.detail_open = false
				else
					state.selected = nil
				end
			elseif ev.act == "show" and state.selected then
				show_agent_in_omp(state, cx, state.selected)
			elseif ev.act == "filter" and type(ev.value) == "string" then
				state.filter = ev.value
			end
		end
	end,

	key = function(state, key, cx)
		local now_ms = state.data and state.data.now
		local all = listed_agents(state.data)
		local _, flat = group_agents(all, state.filter, now_ms, state.open_done)

		local function pick_at(idx: number)
			local agent = flat[idx]
			if not agent then
				return
			end
			state.selected = agent.id
			if not agent.plain then
				fetch_agent_view(state, cx, agent.id)
			else
				state.view_for = agent.id
				state.view_data = nil
				state.view_error = nil
				state.view_generation = nil
				state.view_total = 0
				state.view_loading = false
			end
		end

		if key.name == "j" or key.name == "down" then
			if #flat == 0 then
				return false
			end
			local cur = 0
			for i, a in flat do
				if a.id == state.selected then
					cur = i
					break
				end
			end
			pick_at(math.min(cur + 1, #flat))
			return true
		elseif key.name == "k" or key.name == "up" then
			if #flat == 0 then
				return false
			end
			local cur = #flat + 1
			for i, a in flat do
				if a.id == state.selected then
					cur = i
					break
				end
			end
			pick_at(math.max(cur - 1, 1))
			return true
		elseif key.name == "enter" then
			if not state.selected and #flat > 0 then
				pick_at(1)
				state.detail_open = true
				return true
			elseif state.selected and cx.cols < NARROW_COLS and not state.detail_open then
				state.detail_open = true
				return true
			end
			return false
		elseif key.name == "o" then
			local agent = find_agent(all, state.selected)
			if not agent or agent.plain then
				return false
			end
			show_agent_in_omp(state, cx, agent.id)
			return true
		elseif key.name == "r" then
			state.error = nil
			if not state.data then
				state.loading = true
			end
			if state.poll_now then
				state.poll_now()
			end
			return true
		elseif key.name == "tab" then
			local order = { "all", "active", "needs" }
			local idx = 1
			for i, f in order do
				if f == state.filter then
					idx = i
					break
				end
			end
			local next_idx = if key.shift then ((idx - 2) % #order) + 1 else (idx % #order) + 1
			state.filter = order[next_idx]
			return true
		elseif key.name == "escape" then
			if cx.cols >= NARROW_COLS and state.selected then
				state.detail_open = false
				state.selected = nil
				return true
			elseif state.detail_open then
				state.detail_open = false
				return true
			elseif state.selected then
				state.selected = nil
				return true
			elseif state.filter ~= "all" then
				state.filter = "all"
				return true
			end
			return false
		end
		return false
	end,

	save = function(state)
		return {
			filter = state.filter,
			selected = state.selected,
		}
	end,
}

tern.block.define("agents", agents_block)
