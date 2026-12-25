-- The Huskyline pane: one block with a tab for each view. Every kind of block opens the same pane at its own tab, so two
-- can stand side by side. A view is a file beside this one; `guide.md` says how to change one or add one.

local ui = tern.ui
local field = require("./field")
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
--- From this many columns on, a list and what is picked in it stand side by side.
local WIDE_COLS = 100

local shell = {}
local VIEWS = { require("./start"), require("./needs"), require("./jobs"), require("./todos"), require("./routines"), require("./machine") }
--- Kinds of block that are no view of their own: which view they open, and how.
local ALSO = {
	["new-project"] = { view = "status", set = function(vs)
		vs.part = "project"
	end },
}
local BY_ID = {}
for _, view in VIEWS do
	BY_ID[view.id] = view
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

--- What a view may use. `h` belongs to one open pane.
local function helpers(s, cx)
	local h = { wide = true, cols = cx.cols }

	function h.render()
		if not s.closed then
			cx:render()
		end
	end

	--- The action of a button that decides something for the owner. It carries a word only this pane knows, so that nothing
	--- typed or sent into the pane by another program can pass for the owner's tap. Never give such a button a key.
	function h.tap(verb: string, arg: string?): string
		return `do={s.secret or ""}:{verb}:{arg or ""}`
	end

	h.ask = server.ask
	h.as_owner = server.as_owner

	--- Opens an address of somebody else's, where the owner is: on the phone when it was tapped there.
	function h.open(url: string)
		if string.match(url, "^https://") then
			cx:open(url)
		end
	end

	function h.toast(level: string, text: string)
		cx:toast(level, text)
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

	--- The name of a page, what is known about it, and the buttons that belong to all of it.
	function h.head(title: string, meta: string?, buttons: { any }?, tone: string?)
		return ui.node("row", { key = "head", justify = "between", align = "center", gap = "sm" }, {
			ui.node("text", { spans = { ui.span(title, if tone then `title {tone}` else "title"), ui.span(if meta and meta ~= "" then `   {meta}` else "", "muted") }, grow = 1, basis = 0 }),
			if buttons then ui.node("row", { key = "end", gap = "sm" }, buttons) else nil,
		})
	end

	--- The button that reads a page again.
	function h.refresh()
		return ui.button(if h.wide then "Refresh" else "", { key = "refresh", icon = "repeat", title = "Refresh", busy = s.loading[s.tab] ~= nil and s.asked, actions = { click = "refresh" } })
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

	--- What stands where has changed in this view.
	function h.moved(id: string)
		s.moved[id] = tern.now()
	end

	--- Shows another tab, and there the thing with this id.
	function h.go(tab: string, item: string?)
		h.show(tab)
		local view = BY_ID[tab]
		if item and view and view.pick then
			view.pick(s.views[tab], item)
		end
	end

	--- Reads a view again. `asked` when it was asked for just now, and not only the clock.
	function h.reload(id: string?, asked: boolean?)
		local view = BY_ID[id or s.tab]
		if s.loading[view.id] and tern.now() - s.loading[view.id] < (if view.slow then LOST_SLOW_MS else LOST_MS) then
			-- What is being read may be older than what was just done.
			s.again[view.id] = if asked or s.again[view.id] == "asked" then "asked" else "clock"
			return
		end
		s.loading[view.id] = tern.now()
		view.load(s.views[view.id], h, function(problem: string?)
			s.loading[view.id] = nil
			s.problems[view.id] = problem
			s.secret = s.secret or server.secret_word(tostring(s.pane))
			local again = s.again[view.id]
			if again then
				s.again[view.id] = nil
				h.reload(view.id, again == "asked")
			end
			s.asked = false
			h.render()
		end, asked == true)
	end

	return h
end

local function look(s, h, asked: boolean?)
	if s.timer then
		s.timer:cancel()
		s.timer = nil
	end
	if s.closed or not running(s.pane) then
		return
	end
	s.asked = asked == true
	h.reload(s.tab, asked)
	if s.tab ~= "needs" then
		-- Its number stands on the tab.
		h.reload("needs")
	end
	local used = s.used_at and tern.now() - s.used_at < IN_USE_MS
	s.timer = tern.timer(if used or is_visible(s.pane) then LOOK_MS else LOOK_HIDDEN_MS, function()
		look(s, h)
	end)
end

local function show(s, h, tab: string)
	if BY_ID[tab] and tab ~= s.tab then
		h.stop_typing()
		s.confirm = nil
		s.tab = tab
		look(s, h)
	end
end

local function body(s, h, view): { any }
	local vs = s.views[view.id]
	local problem = s.problems[view.id]
	if not vs.data then
		if not problem then
			return { ui.node("skeleton", { key = "body", shape = "rows", rows = 5 }) }
		end
		return { ui.node("empty", { key = "body", icon = "warn", tone = "error", title = "Huskyline does not answer", text = problem }, {
			ui.button("Start it", { busy = s.starting, actions = { click = "start" } }),
		}) }
	end
	local nodes = view.view(vs, h)
	-- Until the owner has used the panes on a phone for a while; then the pages go, and this with them.
	if view.page then
		table.insert(nodes, ui.button("Open as a web page", { key = "page", variant = "quiet", size = "sm", icon = "globe", actions = { click = "page" } }))
	end
	if problem then
		table.insert(nodes, 1, ui.text({ ui.span("No connection to Huskyline, so this may be old. What you type is kept.", "warning") }))
	end
	return nodes
end

local function draw(s, h, cx)
	h.cols, h.wide = cx.cols, cx.cols >= WIDE_COLS
	local tabs = {}
	for _, view in VIEWS do
		local n = view.count and view.count(s.views[view.id])
		table.insert(tabs, { id = view.id, label = if n and n > 0 then { ui.span(view.label .. " "), ui.span(tostring(n), "muted") } else view.label })
	end
	local view = BY_ID[s.tab]
	local main = if #tabs > 1 then { ui.node("tabs", { key = "tabs", active = s.tab, items = tabs }) } else {}
	table.insert(main, ui.node("col", { key = view.id, gap = "lg" }, body(s, h, view)))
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
	return { main = ui.node("col", { gap = "lg" }, main), dock = if #dock > 0 then ui.node("col", { gap = "sm" }, dock) else nil }
end

--- A tap on a button made with `h.tap`.
local function tapped(s, h, value: string)
	local word, verb, arg = string.match(value, "^(%x*):([%a_]+):(.*)$")
	if not s.secret then
		h.toast("error", "Huskyline is not ready yet. Try again in a moment.")
		return
	end
	if word ~= s.secret then
		tern.log.warn("An action without this pane's word was left out")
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
	if s.moved[s.tab] and tern.now() - s.moved[s.tab] < MOVED_MS then
		return
	end
	local view = BY_ID[s.tab]
	view.tap(s.views[view.id], h, verb, arg)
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
	elseif ev.ev == "select" and ev.id == "main.tabs" then
		show(s, h, ev.item)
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
	elseif ev.ev == "action" and ev.act == "do" then
		tapped(s, h, ev.value or "")
	elseif ev.ev == "action" and ev.act == "cancel" then
		s.confirm = nil
	elseif ev.ev == "action" and ev.act == "refresh" then
		look(s, h, true)
	elseif ev.ev == "action" and ev.act == "page" then
		cx:open(server.page(BY_ID[s.tab].page))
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
		if key.name == "enter" and view.enter and view.enter(s.views[view.id], h, s.focus) then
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
	if key.name == "tab" and #VIEWS > 1 then
		local at = 1
		for i, view in VIEWS do
			if view.id == s.tab then
				at = i
			end
		end
		show(s, h, VIEWS[(at - 1 + (if key.shift then -1 else 1)) % #VIEWS + 1].id)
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

local function definition(first: string, set)
	return {
		font = "sans",
		features = { "edit", "undo" },
		init = function(cx, _args, saved)
			saved = if type(saved) == "table" then saved else {}
			local s = {
				pane = cx.pane,
				first = first,
				set = set,
				tab = if BY_ID[saved.tab] then saved.tab else first,
				views = {},
				fields = {},
				below = {},
				folds = {},
				loading = {},
				again = {},
				moved = {},
				problems = {},
				secret = server.secret_word(tostring(cx.pane)),
			}
			for name, text in saved.fields or {} do
				s.fields[name] = field.new(text)
			end
			for _, view in VIEWS do
				s.views[view.id] = view.new((saved.views or {})[view.id])
			end
			if set and not saved.tab then
				set(s.views[first])
			end
			s.h = helpers(s, cx)
			s.h.show = function(tab: string)
				show(s, s.h, tab)
			end
			instances[cx.pane] = s
			look(s, s.h)
			return s
		end,
		title = function(s)
			local view = BY_ID[s.tab]
			local n = view.count and view.count(s.views[view.id])
			return if n and n > 0 then `{view.title} · {n}` else view.title
		end,
		view = function(s, cx)
			return draw(s, s.h, cx)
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
			return { tab = s.tab, fields = fields, views = views }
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
	for _, view in VIEWS do
		tern.block.define(view.id, definition(view.id))
	end
	for kind, also in ALSO do
		tern.block.define(kind, definition(also.view, also.set))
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

-- A command for a view whose pane is already open, perhaps with another tab in front.
tern.on("message", function(ev)
	if type(ev.data) ~= "table" or ev.data.op ~= "show" then
		return nil
	end
	local s = instances[ev.data.pane]
	if s then
		show(s, s.h, s.first)
		if s.set then
			s.set(s.views[s.first])
		end
		s.h.render()
	end
	return { ok = s ~= nil }
end)

return shell
