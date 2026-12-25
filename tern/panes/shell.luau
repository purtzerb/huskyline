-- The Huskyline pane: one block with a tab for each view. Every kind of block opens the same pane at its own tab, so two
-- can stand side by side. A view is a file beside this one; `guide.md` says how to change one or add one.

local ui = tern.ui
local about = require("./about")
local field = require("./field")
local leads = require("./leads")
local naming = require("./name")
local connections = require("./connections")
local starts = require("./starts")
local look_at = require("./look")
local line = require("./line")
local server = require("./server")
local words = require("./words")

local LOOK_MS = 10_000
local LOOK_HIDDEN_MS = 30_000
--- A pane somebody just used is on a screen, whatever the Mac's own windows say: a phone reports nothing.
local IN_USE_MS = 120_000
--- How long Undo is offered. The server takes it for a few seconds longer.
local UNDO_MS = 10_000
--- When something else has come under the finger, by an answer or because a list changed, a tap already on its way must
--- not decide on it.
local MOVED_MS = 700
--- A reading this old got lost, and the next one may start. A `slow` view asks for more than its files.
local LOST_MS = 30_000
local LOST_SLOW_MS = 150_000
--- While something newer is on its way it is asked for again this soon, then ever more slowly.
local SOON_MS = 1_000
--- The other views are read one after another, so that each is there when they goe to it.
local AHEAD_MS = 150
--- What changes only by itself, such as "5 min ago", is drawn again after this long.
local REDRAW_MS = 60_000
--- So long after they touched the pane it is drawn whatever comes.
local TOUCHED_MS = 10_000
--- From this many columns on, a list and what is picked in it stand side by side.
local WIDE_COLS = 100
--- And from this many, about 1100 points, a page of short things has two columns.
local BROAD_COLS = 138

--- With fewer than this, a phone with large text, only the chosen tab keeps its word.
local TIGHT_COLS = 40
--- A block has one width for all who look at it, that of the window used last, and it jumps between a Mac and a phone. So a
--- limit is only passed when the width is this many beyond it, and stays there this long.
local LIMIT_GAP = 6
local SETTLE_MS = 2_000

local shell = {}
local TABS = require("./views")
--- Kinds of block from before there was one pane, with the view each opens. Open panes keep their kind.
local KINDS = { needs = "needs", jobs = "jobs", agents = "agents", todos = "todos", routines = "routines", machine = "machine", status = "today", ["new-project"] = "project" }
local VIEWS, BY_ID, TAB_OF = {}, {}, {}
for _, tab in TABS do
	for _, view in tab.views do
		table.insert(VIEWS, view)
		BY_ID[view.id], TAB_OF[view.id] = view, tab
	end
end

local instances = {}
local is_visible: (number) -> boolean

local function running(pane: number): boolean
	for _, p in tern.pane.list() do
		if p.pane == pane then
			return true
		end
	end
	return false
end

local function subs(s, tab): { any }
	local list = {}
	for _, view in tab.views do
		if view.parts then
			for _, part in view.parts(s.views[view.id]) do
				table.insert(list, { at = `{view.id}/{part.id}`, label = part.label, icon = part.icon })
			end
		else
			table.insert(list, { at = view.id, label = view.label, icon = view.icon })
		end
	end
	return list
end

--- What the chosen one of them is called.
local function list_name(s): string?
	local view = BY_ID[s.tab]
	for _, part in if view.parts then view.parts(s.views[view.id]) else {} do
		if part.id == s.views[view.id].part then
			return part.label
		end
	end
	return view.label
end

--- What a view may use. `h` belongs to one open pane.
local function helpers(s, cx)
	local h = { wide = true }

	--- Draws the pane again. Left out while an answer comes in that says nothing new.
	function h.render()
		local now = tern.now()
		if s.closed or (s.nothing_new and now - s.drawn_at < REDRAW_MS and now - (s.used_at or 0) > TOUCHED_MS) then
			return
		end
		cx:render()
	end

	--- Runs a part of the loading of a view. What it asks for belongs to that loading, also when the answers come later.
	local function within(load, work, ...)
		local before, new = s.load, s.nothing_new
		s.load, s.nothing_new = load, false
		local ok, why = pcall(work, ...)
		s.load, s.nothing_new = before, new
		if not ok then
			error(why, 0)
		end
	end

	--- Hands an answer on, and notes whether it has anything new for the view that is being loaded.
	local function heard(name: string, done)
		local load = s.load
		return function(value, problem, refused, gone, about)
			within(load, function()
				if load then
					local key = `{load.id} {name}`
					local same = about ~= nil and s.got[key] == value
					s.got[key] = about and value
					s.nothing_new = same
					load.same = load.same and same
					load.coming = load.coming or (about ~= nil and about.coming)
					if about and about.old and about.at then
						load.at = math.min(load.at or about.at, about.at)
					end
				end
				done(value, problem, refused, gone)
			end)
		end
	end

	--- The action of a button that decides something for the owner. It carries a word only this pane knows, so that nothing
	--- typed or sent into the pane by another program can pass for their tap. Never give such a button a key.
	function h.tap(verb: string, arg: string?): string
		return `do={s.secret or ""}:{verb}:{arg or ""}`
	end

	function h.ask(method: string, body: any, done, timeout: number?)
		server.ask(method, body, heard(method, done), timeout, s.load and s.load.how)
	end

	--- A view of the server as it is now, and not as it was read last. It can take a while.
	function h.anew(method: string, done)
		server.ask(method, {}, heard(method, done), nil, "fresh")
	end

	function h.as_owner(path: string, body: any, done, timeout: number?)
		server.as_owner(path, body, heard(path, done), timeout, s.load and s.load.how)
	end

	--- Opens an address of somebody else's, where the owner is: on their phone when they tapped there.
	function h.open(url: string)
		if string.match(url, "^https://") then
			cx:open(url)
		end
	end

	--- Whether this view is the one on screen.
	function h.on(id: string): boolean
		return s.tab == id and not s.closed
	end

	--- Puts words on the clipboard where the owner is.
	function h.copy(text: string)
		cx:copy(text)
	end

	--- Whether the owner can see this pane: it is on a screen, or they used it a moment ago. Never for a view that is only read ahead.
	function h.visible(): boolean
		if s.load and s.load.id ~= s.tab then
			return false
		end
		return is_visible(s.pane) or (s.used_at ~= nil and tern.now() - s.used_at < IN_USE_MS)
	end

	--- Hands a picture to Tern. The answer is the `blob` of an `image` node.
	function h.blob(bytes: buffer | string, mime: string): string
		return cx:blob(bytes, mime)
	end

	function h.toast(level: string, text: string)
		cx:toast(level, naming.shown(text))
	end

	--- A text field. Its text stays through reloads until `h.clear(name)`. `below` is the key of the node beside it that
	--- should stay in sight over the phone's keyboard: the buttons that send what is typed.
	function h.field(name: string, opts)
		local f = s.fields[name]
		s.below[name] = opts.below
		return ui.node(if opts.one then "input" else "editor", {
			key = `field-{name}`,
			text = if f then f.text else "",
			cursor = if f then f.cursor else 0,
			placeholder = opts.placeholder,
			aria = opts.aria or opts.placeholder,
			readonly = opts.readonly,
			variant = "field",
			maxLines = opts.lines or 8,
			icon = opts.icon,
			grow = opts.grow,
		})
	end

	function h.typed(name: string): string
		local f = s.fields[name]
		return if f then words.trim(f.text) else ""
	end

	function h.type(name: string, text: string)
		local f = s.fields[name] or field.new()
		s.fields[name] = f
		field.put(f, text)
	end

	--- Puts a text in a field that was there before they typed, so there is nothing to undo.
	function h.fill(name: string, text: string)
		s.fields[name] = field.new(text)
	end

	function h.clear(name: string)
		s.fields[name] = nil
		if s.focus == name then
			h.stop_typing()
		end
	end

	--- What is typed in fields whose name starts with `prefix`.
	function h.drafts(prefix: string): { [string]: string }
		local found = {}
		for name, f in s.fields do
			if string.sub(name, 1, #prefix) == prefix and words.trim(f.text) ~= "" then
				found[string.sub(name, #prefix + 1)] = f.text
			end
		end
		return found
	end

	--- Scrolls the field that has the keyboard, and what is below it, over that keyboard.
	function h.in_sight()
		if s.focus then
			local below = s.below[s.focus]
			cx:frame({ { "reveal", if below then `{string.match(s.focus_id, "^(.*%.)")}{below}` else s.focus_id, "nearest" } })
		end
	end

	function h.reveal(id: string)
		cx:frame({ { "reveal", id, "start" } })
	end

	--- Puts the phone's keyboard away.
	function h.stop_typing()
		if s.focus then
			s.focus = nil
			cx:frame({ { "focus", tern.json.null } })
		end
	end

	--- The name of something, what is known about it, and its buttons.
	function h.heading(title: string, meta: string?, buttons: { any }?, tone: string?)
		return ui.node("row", { key = "head", justify = "between", align = "center", gap = "sm" }, {
			ui.node("text", { spans = { ui.span(title, if tone then `title {tone}` else "title"), ui.span(if meta and meta ~= "" then (if title == "" then meta else `   {meta}`) else "", "muted") }, grow = 1, basis = 0 }),
			if buttons then ui.node("row", { key = "end", gap = "sm" }, buttons) else nil,
		})
	end

	--- The heading of a page, with the sentence that says what the page is for.
	function h.head(title: string, meta: string?, buttons: { any }?, tone: string?)
		local sentence = about.sentence(h.at())
		-- The tab and the row below it say already where one is, so no word stands there twice.
		local told = title == list_name(s) or title == TAB_OF[s.tab].label or title == BY_ID[s.tab].title
		if told and sentence and (not meta or meta == "") then
			return ui.node("row", { key = "named", gap = "sm", align = "center", justify = "between" }, words.nodes(
				ui.node("col", { key = "text", grow = 1, basis = 0 }, { sentence }),
				if buttons then ui.node("row", { key = "end", gap = "sm" }, buttons) else nil
			))
		end
		local top = if told then h.heading("", meta, buttons) else h.heading(title, meta, buttons, tone)
		return if sentence then ui.node("col", { key = "named", gap = "xs" }, { top, sentence }) else top
	end

	--- What a project is, in one sentence of `config.json`, to stand under its name. Nil when nobody wrote one.
	function h.about(project: string): any?
		local text = s.projects[project]
		return if text then words.muted(text) else nil
	end

	--- A window over the pane; on the phone it comes up from the bottom. Esc or a tap beside it closes it.
	function h.pop(key: string, title: string, nodes: { any }): any
		return ui.node("overlay", { key = key, head = { ui.span(title) }, modal = true, size = if h.wide then "sm" else 0.6, side = if h.wide then nil else "bottom", actions = { outside = "pop=" } }, {
			ui.node("col", { key = "in", gap = "md" }, nodes),
			ui.button("Close", { key = "close", variant = "quiet", actions = { click = "pop=" } }),
		})
	end

	function h.pane(): number
		return s.pane
	end

	--- What was made for them to look at: kept in one place, as Today and the requests both show it.
	function h.look()
		return s.look
	end

	function h.show_pop(name: string)
		s.pop = name
	end

	function h.close_pop()
		s.pop = nil
	end

	--- The button that reads a page again.
	function h.refresh()
		return ui.button("", { key = "refresh", icon = "repeat", title = "Refresh", busy = s.loading[s.tab] ~= nil and s.asked, actions = { click = "refresh" } })
	end

	--- Asks once more before `go` runs.
	function h.confirm(question: string, detail: string, label: string, go: () -> ())
		s.confirm = { question = question, detail = detail, label = label, go = go }
	end

	--- Offers to take back what one tap did.
	function h.offer_undo(text: string, undo: () -> ())
		local offer = { text = text, undo = undo }
		s.offer = offer
		tern.timer(UNDO_MS, function()
			if s.offer == offer then
				s.offer = nil
				h.render()
			end
		end)
	end

	--- Whether a fold is open, remembered while the pane lives.
	function h.fold(key: string, head: string, children: { any })
		return ui.node("section", { key = `fold-{key}`, head = { ui.span(head, "muted") }, collapsible = true, collapsed = not s.folds[key] }, if s.folds[key] then children else {})
	end

	--- What stands where has changed in this view, or in the one on screen.
	function h.moved(id: string?)
		s.moved[id or s.tab] = tern.now()
	end

	--- When the owner last looked, on whichever device: `{ at, problems }`. Nil until it is read.
	function h.seen()
		return s.line.seen
	end

	--- They has seen what is on screen: all up to `at`, and these problems.
	function h.saw(at: number, problems: { string })
		s.line.seen = { at = at, problems = problems }
		server.as_owner("/owner/seen", { at = at, problems = tern.json.array(problems) }, function()
			line.load(s.line, h)
		end)
	end

	--- A word nobody can guess, as a name for something they send.
	function h.new_word(): string
		return server.secret_word(tostring(s.pane)) or tern.sha256(tostring(math.random()))
	end

	--- Shows another view ("jobs", or "jobs/done" for a part of it), and there the thing with this id.
	function h.go(at: string, item: string?)
		if not h.show(at) then
			return
		end
		local id = string.match(at, "^[%w%-]+")
		local view = BY_ID[id]
		if item and view and view.pick then
			view.pick(s.views[id], h, item)
		end
	end

	--- What another view knows, for a view that shows a card of it.
	--- What was answered or allowed changes what empty tabs offer.
	function h.starts_again()
		starts.load(s.starts, h)
	end

	--- Whether a tab without content already says so and offers something.
	function h.offers_start(id: string): boolean
		return type(s.starts.tabs[id]) == "table"
	end

	function h.state(id: string)
		return s.views[id]
	end

	--- How many things wait for the owner in another view.
	function h.count(id: string): number
		return BY_ID[id].count(s.views[id]) or 0
	end

	--- Reads a view again. `asked` when the owner wants it now, and not only the clock.
	function h.reload(id: string?, asked: boolean?)
		local view = BY_ID[id or s.tab]
		if s.loading[view.id] and tern.now() - s.loading[view.id] < (if view.slow then LOST_SLOW_MS else LOST_MS) then
			-- What is being read may be older than what was just done.
			s.again[view.id] = if asked or s.again[view.id] == "asked" then "asked" else "clock"
			return
		end
		s.loading[view.id] = tern.now()
		-- One that is only read ahead is content with what is known.
		local seen = h.visible() and (view.id == s.tab or s.tried[view.id])
		s.tried[view.id] = true
		local load = { id = view.id, how = if asked then "fresh" elseif seen then "look" else "quiet", same = true, coming = false }
		within(load, view.load, s.views[view.id], h, function(problem: string?)
			s.loading[view.id] = nil
			local was, aged = s.problems[view.id], s.aged[view.id]
			s.problems[view.id], s.aged[view.id] = problem, load.at
			local first = not s.loaded[view.id] and not problem
			s.loaded[view.id] = s.loaded[view.id] or first
			if s.since and s.since.id == view.id and not problem then
				server.waited(view.id, tern.now() - s.since.at)
				s.since = nil
			end
			if not s.secret then
				s.secret, first = server.secret_word(tostring(s.pane)), true
			end
			s.nothing_new = load.same and not first and not asked and was == problem and aged == load.at
			if view.id == s.tab then
				s.asked = false
				s.loaded_now(load)
			end
			local again = s.again[view.id]
			if again then
				s.again[view.id] = nil
				h.reload(view.id, again == "asked")
			end
			h.render()
		end, asked == true)
	end

	return h
end

local look
local function look_in(s, h, ms: number)
	if s.timer then
		s.timer:cancel()
	end
	s.timer = tern.timer(ms, function()
		starts.follow(s.starts, h)
		look(s, h)
	end)
end

function look(s, h, asked: boolean?)
	if s.timer then
		s.timer:cancel()
		s.timer = nil
	end
	if s.closed or not running(s.pane) then
		return
	end
	s.asked = asked == true
	look_in(s, h, if h.visible() then BY_ID[s.tab].every or LOOK_MS else LOOK_HIDDEN_MS)
	h.reload(s.tab, asked)
	line.load(s.line, h)
	if asked then
		leads.load(s.leads, h)
	end
	if s.tab ~= "needs" then
		-- Its number stands on the tab.
		h.reload("needs")
	end
end

--- Reads the views they have not been to, those of the same tab first, so that each is there when they goe to it.
local function ahead(s, h)
	if s.closed or not h.visible() then
		s.ahead = false
		return
	end
	s.ahead = true
	local next_one
	for _, view in VIEWS do
		if not s.tried[view.id] and (not next_one or TAB_OF[view.id] == TAB_OF[s.tab]) then
			next_one = view.id
			if TAB_OF[view.id] == TAB_OF[s.tab] then
				break
			end
		end
	end
	if next_one then
		h.reload(next_one)
		tern.timer(AHEAD_MS, function()
			ahead(s, h)
		end)
	end
end

--- The view they see has been read. What is newer than that is asked for soon, and the others after it.
local function loaded_now(s, h, load)
	s.tries = if load.coming then (s.tries or 0) + 1 else 0
	if load.coming and h.visible() then
		look_in(s, h, math.min(BY_ID[s.tab].every or LOOK_MS, SOON_MS * 2 ^ (s.tries - 1)))
	end
	if not s.ahead then
		ahead(s, h)
	end
end

local function show(s, h, tab: string)
	if BY_ID[tab] and tab ~= s.tab then
		h.stop_typing()
		s.confirm = nil
		local old = BY_ID[s.tab]
		if old.leave then
			old.leave(s.views[old.id])
		end
		s.tab = tab
		s.last[TAB_OF[tab].id] = tab
		s.tries = 0
		s.since = if s.loaded[tab] then nil else { id = tab, at = tern.now() }
		h.starts_again()
		look(s, h)
	end
end

--- What stands below a tab: its views, and a view with parts as each of those. A name is "view" or "view/part".

local function place(s): string
	local view = BY_ID[s.tab]
	return if view.parts then `{s.tab}/{s.views[s.tab].part}` else s.tab
end

--- Goes to such a place. False when there is none of that name.
local function go(s, h, at: string): boolean
	local id, part = string.match(at, "^([%w%-]+)/?(.*)$")
	if not id or not BY_ID[id] then
		return false
	end
	local view = BY_ID[id]
	if view.parts and string.find(at, "/", 1, true) and s.views[id].part ~= part then
		s.views[id].part = part
		if view.part then
			view.part(s.views[id], h)
		end
	end
	show(s, h, id)
	return true
end

local function body(s, h, view): { any }
	local vs = s.views[view.id]
	local problem = s.problems[view.id]
	if not vs.data then
		if not problem then
			return { ui.node("skeleton", { key = "body", shape = "rows", rows = 5 }) }
		end
		return { ui.node("empty", { key = "body", icon = "warn", tone = "error", title = "Huskyline is not responding", text = problem }, {
			ui.button("Start it", { busy = s.starting, actions = { click = "start" } }),
		}) }
	end
	local nodes = view.view(vs, h)
	if s.aged[view.id] and not problem then
		table.insert(nodes, 1, words.muted(`This is from {words.ago(s.aged[view.id])}.`))
	end
	if problem then
		table.insert(nodes, 1, ui.text({ ui.span("No connection to Huskyline, so this may be old. What you type is kept.", "warning") }))
	end
	return nodes
end

--- How much waits for them in the views of a tab.
local function waiting(s, tab): number
	local n = 0
	for _, view in tab.views do
		n += if view.count then view.count(s.views[view.id]) or 0 else 0
	end
	return n
end

--- The tabs, the same on every screen and always all in sight: an icon with its count over a word. Each takes an equal part of
--- the width, whoever looks, so none can push another off the screen.
local function tab_row(s, tight: boolean): any
	local nodes, now = {}, TAB_OF[s.tab]
	for i, tab in TABS do
		local on, n = tab == now, waiting(s, tab)
		nodes[i] = ui.node("col", { key = tab.id, grow = if tight and on then 2 else 1, basis = 0, align = "center", gap = "none", title = tab.label, aria = if n > 0 then `{tab.label}, {n} for you` else tab.label, actions = { click = `tab={tab.id}` } }, words.nodes(
			ui.node("row", { key = "top", gap = "xs", align = "center", justify = "center", min = { h = "1lines" } }, words.nodes(
				ui.node("icon", { name = tab.icon, tone = if on then "accent" else "muted" }),
				if n > 0 then words.plain(if n > 99 then "99+" else tostring(n), "accent strong") else nil
			)),
			if on or not tight then ui.node("text", { key = "word", spans = { ui.span(tab.label, if on then "accent" else "muted") }, lines = 1 }) else nil
		))
	end
	return ui.node("row", { key = "tabs", gap = "none", align = "start", max = { w = "110ch" } }, nodes)
end

--- Whether the width passed a limit for good. The first time it is taken as it is.
local function passed(s, h, name: string, cols: number, limit: number): boolean
	local was = s.widths[name]
	if was == nil then
		s.widths[name] = cols >= limit
		return s.widths[name]
	end
	local beyond = if was then cols < limit - LIMIT_GAP else cols >= limit + LIMIT_GAP
	if not beyond then
		s.passing[name] = nil
	elseif not s.passing[name] then
		s.passing[name] = tern.now()
		tern.timer(SETTLE_MS + 100, h.render)
	elseif tern.now() - s.passing[name] >= SETTLE_MS then
		s.widths[name], s.passing[name] = not was, nil
	end
	return s.widths[name]
end

local function draw(s, h, cx)
	s.drawn_at = tern.now()
	h.wide, h.broad = passed(s, h, "wide", cx.cols, WIDE_COLS), passed(s, h, "broad", cx.cols, BROAD_COLS)
	local view = BY_ID[s.tab]
	local main = line.top(s.line, h, { leads.button(s.leads, h), ui.button("?", { key = "help", title = "What is this page?", actions = { click = "pop=help" } }) })
	table.insert(main, 2, tab_row(s, not passed(s, h, "word", cx.cols, TIGHT_COLS)))
	local below, now = subs(s, TAB_OF[s.tab]), place(s)
	if #below > 1 then
		for i, sub in below do
			below[i] = ui.button(sub.label, { key = `s{i}`, size = "sm", variant = "quiet", icon = sub.icon, on = sub.at == now, actions = { click = `sub={sub.at}` } })
		end
		-- They wrap: a strip would cut off what does not fit on a phone, and a list to open would cost a second tap.
		table.insert(main, ui.node("row", { key = "subs", gap = "xs", wrap = true }, below))
	end
	local layer
	if s.pop == "help" then
		layer = ui.col({ about.pop(now, view.title, h) })
	elseif s.pop == "sample" then
		layer = ui.col({ starts.sample(s.starts, h) })
	elseif s.pop == "leads" then
		layer = ui.col({ leads.pop(s.leads, h) })
	end
	local found = line.results(s.line, h)
	if found then
		return { layer = layer, main = ui.node("col", { gap = "lg" }, { main[1], ui.node("col", { key = "found", gap = "lg", max = { w = "110ch" } }, found) }) }
	end
	local content, start = body(s, h, view), starts.card(s.starts, h, view.id)
	if start then
		-- Below what the page is for, where it has such a line.
		table.insert(content, if #content > 1 then 2 else 1, start)
	end
	table.insert(main, ui.node("col", { key = view.id, gap = "lg" }, content))
	local dock = if view.dock and s.views[view.id].data then view.dock(s.views[view.id], h) else {}
	if s.confirm then
		table.insert(dock, 1, ui.node("card", { key = "confirm", tone = "error", head = s.confirm.question }, {
			words.muted(s.confirm.detail),
			ui.node("row", { key = "do", gap = "sm" }, {
				ui.button("Cancel", { variant = "quiet", actions = { click = "cancel" } }),
				ui.button(s.confirm.label, { variant = "danger", actions = { click = h.tap("confirm") } }),
			}),
		}))
	end
	if s.offer then
		table.insert(dock, 1, ui.node("row", { key = "undo", gap = "sm", justify = "between", align = "center" }, {
			words.plain(s.offer.text, "strong"),
			ui.button("Undo", { icon = "undo", actions = { click = h.tap("undo") } }),
		}))
	end
	return { layer = layer, main = ui.node("col", { gap = "lg" }, main), dock = if #dock > 0 then ui.node("col", { gap = "sm" }, dock) else nil }
end

--- A tap on a button made with `h.tap`.
local function tapped(s, h, value: string)
	local word, verb, arg = string.match(value, "^(%x*):([%a_]+):(.*)$")
	if not s.secret then
		h.toast("error", "Huskyline is not ready yet. Try again in a moment.")
		return
	end
	if word ~= s.secret then
		tern.log.warn("An action without this pane's word was ignored")
		return
	end
	if verb == "undo" then
		local offer = s.offer
		s.offer = nil
		if offer then
			offer.undo()
		end
		return
	end
	if verb == "confirm" then
		local asked = s.confirm
		s.confirm = nil
		if asked then
			asked.go()
		end
		return
	end
	-- A view may show a card of another one, and its tap waits for both.
	for _, id in { s.tab, BY_ID[s.tab].holds or s.tab } do
		-- A card they threw is the one they had in their hand, wherever it stood.
		if verb ~= "throw" and s.moved[id] and tern.now() - s.moved[id] < MOVED_MS then
			return
		end
	end
	if verb == "line" then
		line.tap(s.line, h, arg)
		return
	elseif verb == "leadchat" then
		leads.tap(s.leads, h, arg)
		return
	elseif verb == "show" then
		look_at.tap(s.look, h, arg)
		return
	elseif verb == "starts" then
		starts.tap(s.starts, h, arg)
		return
	end
	local view = BY_ID[s.tab]
	view.tap(s.views[view.id], h, verb, arg)
end

--- They went somewhere. A new pane opens where they were last.
local function remember(s)
	pcall(tern.kv.set, "last", place(s))
	about.visited(place(s))
end

local function on_event(s, h, ev, cx)
	s.used_at = tern.now()
	local name = type(ev.id) == "string" and string.match(ev.id, "field%-([%w%-_]+)$")
	if ev.ev == "focus" and name then
		s.focus, s.focus_id = name, ev.id
		cx:frame({ { "focus", ev.id } })
		h.in_sight()
	elseif ev.ev == "edit" and name then
		s.fields[name] = s.fields[name] or field.new()
		field.edit(s.fields[name], ev)
	elseif ev.ev == "undo" and name and s.fields[name] then
		field.undo(s.fields[name])
	elseif ev.ev == "action" and ev.act == "tab" then
		for _, tab in TABS do
			if tab.id == ev.value then
				show(s, h, s.last[tab.id] or tab.views[1].id)
				remember(s)
			end
		end
	elseif ev.ev == "select" and type(ev.id) == "string" and type(ev.item) == "string" then
		local view = BY_ID[s.tab]
		if view.select then
			view.select(s.views[view.id], h, ev.id, ev.item)
		end
	elseif ev.ev == "toggle" and type(ev.id) == "string" and ev.collapsed ~= nil then
		local fold = string.match(ev.id, "fold%-([%w%-_]+)$")
		if fold then
			s.folds[fold] = not ev.collapsed
		end
	elseif ev.ev == "change" and type(ev.id) == "string" then
		-- A drawing on a picture, or a card swiped to. It carries no word of this pane, so it may only fill in what a tap sends.
		local view = BY_ID[s.tab]
		if view.change then
			view.change(s.views[view.id], h, ev.id, ev.value)
		end
	elseif ev.ev == "action" and ev.act == "do" then
		tapped(s, h, ev.value or "")
	elseif ev.ev == "action" and ev.act == "pop" then
		s.pop = if ev.value and ev.value ~= "" then ev.value else nil
		h.stop_typing()
	elseif ev.ev == "action" and ev.act == "got" then
		about.got(ev.value or "")
	elseif ev.ev == "action" and ev.act == "leads" then
		leads.act(s.leads, h, ev.value or "")
	elseif ev.ev == "action" and ev.act == "starts" then
		starts.act(s.starts, h, ev.value or "")
	elseif ev.ev == "action" and ev.act == "line" then
		line.act(s.line, h, ev.value or "")
	elseif ev.ev == "action" and ev.act == "sub" then
		go(s, h, ev.value or "")
		remember(s)
	elseif ev.ev == "action" and ev.act == "cancel" then
		s.confirm = nil
	elseif ev.ev == "action" and ev.act == "refresh" then
		look(s, h, true)
		starts.load(s.starts, h)
	elseif ev.ev == "action" and ev.act == "start" then
		s.starting = true
		server.start(function()
			s.starting = false
			look(s, h)
			h.render()
		end)
	elseif ev.ev == "action" then
		local view = BY_ID[s.tab]
		view.act(s.views[view.id], h, ev.act, ev.value or "")
	end
end

--- Keys type and move. None of them decides anything: any program can send keys to a pane.
local function on_key(s, h, key): boolean
	s.used_at = tern.now()
	if s.focus then
		if key.name == "escape" then
			h.stop_typing()
			return true
		end
		local view = BY_ID[s.tab]
		if key.name == "enter" and s.focus == "line" then
			line.find(s.line, h)
			return true
		elseif key.name == "enter" and view.enter and view.enter(s.views[view.id], h, s.focus) then
			return true
		end
		local f = s.fields[s.focus] or field.new()
		s.fields[s.focus] = f
		if field.key(f, key) then
			h.in_sight()
			return true
		end
		return false
	end
	if s.pop then
		if key.name == "escape" then
			s.pop = nil
		end
		-- Nothing beneath it hears the keys.
		return true
	end
	if key.name == "tab" then
		local at = table.find(TABS, TAB_OF[s.tab]) :: number
		local tab = TABS[(at - 1 + (if key.shift then -1 else 1)) % #TABS + 1]
		show(s, h, s.last[tab.id] or tab.views[1].id)
		return true
	elseif key.name == "[" or key.name == "]" then
		local list, now = subs(s, TAB_OF[s.tab]), place(s)
		for i, sub in list do
			if sub.at == now then
				go(s, h, list[(i - 1 + (if key.name == "[" then -1 else 1)) % #list + 1].at)
				break
			end
		end
		return true
	elseif key.name == "escape" and s.line.text then
		line.close(s.line)
		return true
	elseif key.name == "escape" and s.confirm then
		s.confirm = nil
		return true
	elseif key.name == "r" then
		look(s, h, true)
		return true
	end
	local view = BY_ID[s.tab]
	return if view.key then view.key(s.views[view.id], h, key) else false
end

--- `first` is the view a kind of block opens. The one pane has none: it opens where it is told, or where they were last.
local function definition(first: string?)
	return {
		font = "sans",
		features = { "edit", "undo" },
		init = function(cx, args, saved)
			saved = if type(saved) == "table" then saved else {}
			local s = {
				pane = cx.pane,
				tab = if BY_ID[saved.tab] then saved.tab else first or "today",
				last = saved.last or {},
				views = {},
				fields = {},
				line = line.new(),
				leads = leads.new(),
				starts = starts.new(),
				look = look_at.new(),
				projects = {},
				below = {},
				folds = {},
				loading = {},
				again = {},
				moved = {},
				widths = {},
				passing = {},
				problems = {},
				tried = {},
				loaded = {},
				got = {},
				aged = {},
				drawn_at = 0,
				secret = server.secret_word(tostring(cx.pane)),
			}
			for name, text in saved.fields or {} do
				s.fields[name] = field.new(text)
			end
			for _, view in VIEWS do
				s.views[view.id] = view.new((saved.views or {})[view.id])
			end
			s.h = helpers(s, cx)
			s.h.at = function(): string
				return place(s)
			end
			s.h.show = function(at: string): boolean
				return go(s, s.h, at)
			end
			s.loaded_now = function(load)
				loaded_now(s, s.h, load)
			end
			instances[cx.pane] = s
			if not first and not saved.tab then
				local ok, last = pcall(tern.kv.get, "last")
				local at = type(args) == "table" and args[1] or (ok and last)
				if type(at) == "string" then
					go(s, s.h, at)
				end
			end
			s.last[TAB_OF[s.tab].id] = s.tab
			about.visited(place(s))
			s.since = { id = s.tab, at = tern.now() }
			look(s, s.h)
			leads.load(s.leads, s.h)
			starts.load(s.starts, s.h)
			if s.tab == "today" then
				connections.greet(s.views.first, s.h)
			end
			s.h.ask("projects", {}, function(list)
				for _, project in if type(list) == "table" then list else {} do
					s.projects[project.name] = project.about
				end
				s.h.render()
			end)
			return s
		end,
		title = function(s)
			local view = BY_ID[s.tab]
			local n = view.count and view.count(s.views[view.id])
			return naming.shown(if n and n > 0 then `{view.title} · {n}` else view.title)
		end,
		view = function(s, cx)
			local drawn = draw(s, s.h, cx)
			for _, region in { "layer", "main", "dock" } do
				naming.view(drawn[region])
			end
			return drawn
		end,
		event = function(s, ev, cx)
			on_event(s, s.h, ev, cx)
		end,
		resize = function(s)
			s.h.in_sight()
		end,
		key = function(s, key)
			return on_key(s, s.h, key)
		end,
		save = function(s)
			local fields, views = {}, {}
			for name, f in s.fields do
				if f.text ~= "" then
					fields[name] = f.text
				end
			end
			for _, view in VIEWS do
				views[view.id] = view.save and view.save(s.views[view.id])
			end
			return { tab = s.tab, last = s.last, fields = fields, views = views }
		end,
		unmount = function(s)
			s.closed = true
			if s.timer then
				s.timer:cancel()
			end
			instances[s.pane] = nil
		end,
	}
end

--- Defines the block of each view. `visible(pane)` says whether some window shows a pane.
function shell.define(visible)
	is_visible = visible
	tern.block.define("pane", definition())
	for kind, id in KINDS do
		tern.block.define(kind, definition(id))
	end
end

--- Some window began or stopped showing panes.
function shell.windows_changed()
	for pane, s in instances do
		local seen = is_visible(pane)
		if seen and not s.seen then
			look(s, s.h)
		end
		s.seen = seen
	end
end

-- A command for a view while panes are open: the one that shows it already comes to the front, else the one they used last
-- goes there.
tern.on("message", function(ev)
	if type(ev.data) ~= "table" or ev.data.op ~= "show" or type(ev.data.panes) ~= "table" then
		return nil
	end
	local at, best = ev.data.at, nil
	for _, pane in ev.data.panes do
		local s = instances[pane]
		if s and at and s.tab == string.match(at, "^[%w%-]+") then
			best = s
			break
		elseif s and (not best or (s.used_at or 0) > (best.used_at or 0)) then
			best = s
		end
	end
	if not best then
		return {}
	end
	if at then
		go(best, best.h, at)
		-- Any program can run a command, just when they tap.
		best.h.moved(best.tab)
		best.h.render()
	end
	return { pane = best.pane }
end)

return shell
