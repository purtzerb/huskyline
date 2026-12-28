-- The Huskyline pane: one block with a tab for each view. Every kind of block opens the same pane at its own tab, so two
-- can stand side by side. A view is a file beside this one; `guide.md` says how to change one or add one.

local ui = tern.ui
local about = require("./about")
local along = require("./along")
local field = require("./field")
local leads = require("./leads")
local naming = require("./name")
local connections = require("./connections")
local starts = require("./starts")
local compose = require("./compose")
local look_at = require("./look")
local sheet = require("./sheet")
local talk = require("./talk")
local beside = require("./beside")
local thing = require("./thing")
local line = require("./line")
local server = require("./server")
local words = require("./words")

local LOOK_MS = 10_000
local LOOK_HIDDEN_MS = 30_000
--- A pane somebody just used is on a screen, whatever the Mac's own windows say: a phone reports nothing.
local IN_USE_MS = 120_000
--- How long Undo is offered. The server takes it for a few seconds longer.
local UNDO_MS = 10_000
--- A sign that something was done stands this long, and then only a small Undo as long as it can be taken back.
local SIGN_MS = 6_000
--- A glide begins this long after the jump near its end, and is over by then.
local NEAR_MS, GLIDED_MS = 34, 600
--- When something else has come under the finger, by an answer or because a list changed, a tap already on its way must
--- not decide on it.
local MOVED_MS = 700
--- As many columns as no phone upright has.
local PHONE_COLS = 58
--- A reading this old got lost, and the next one may start. A `slow` view asks for more than its files.
local LOST_MS = 30_000
local LOST_SLOW_MS = 150_000
--- While something newer is on its way it is asked for again this soon, then ever more slowly.
local SOON_MS = 1_000
--- And a page that has nothing to show yet is asked for sooner: the server is just starting again.
local FIRST_MS, FIRST_TRIES = 250, 20
--- The other views are read one after another, so that each is there when they goe to it.
local AHEAD_MS = 150
--- What changes only by itself, such as "5 min ago", is drawn again after this long.
local REDRAW_MS = 60_000
--- So long after they touched the pane it is drawn whatever comes.
local TOUCHED_MS = 10_000
--- From this many columns on, a list and what is picked in it stand side by side.
local WIDE_COLS = 100
--- From here on a talk has room for a narrow column beside it, as in half the window of a Mac.
local SIDE_COLS = 84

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

local SYSTEM = TABS[#TABS]

local instances = {}
local is_visible: (number) -> boolean

--- After so long without a touch nobody is at a pane.
local AWAY_MS = 5 * 60_000
--- An older answer stands on Today and calls nobody.
local NEWS_MS = 24 * 3_600_000

--- One pane tells of the newest answer they have not read: the one they used last. With several each would send its own notice.
local function notice_all()
	local best
	for _, s in instances do
		if s.sheet.talk.read and (not best or (s.used_at or 0) > (best.used_at or 0) or ((s.used_at or 0) == (best.used_at or 0) and s.pane < best.pane)) then
			best = s
		end
	end
	-- On a Mac somebody may be reading it from the chair, without a touch.
	local on_mac = false
	for _, s in instances do
		on_mac = on_mac or (not s.phone and is_visible(s.pane))
	end
	for _, s in instances do
		local one, left
		if s == best then
			one, left = talk.first(s.sheet.talk, not s.sheet.talk.held and s.sheet.thing and s.sheet.thing.id or nil)
		end
		one = if one and one.last.at > tern.now() - NEWS_MS then one else nil
		local now = one and `{one.id} {one.last.at}` or nil
		-- Only what needs them reaches the locked phone.
		local waits = one ~= nil and left ~= nil and one.last.forYou ~= "nothing"
		if s.told ~= now then
			s.told, s.notice = now, if waits then one.id else nil
			if one then
				s.h.status(if waits then "blocked" else "done", `The lead answered: {one.title}{if left then `. {left}.` else ""}`)
			else
				s.h.status(nil)
			end
		end
		-- A tap on the phone's notice shows this pane as it is, and nothing here hears of the tap. So the answer is open already. But
		-- nothing opens over what they read: not on a Mac, and not over a page with a talk or a field.
		if waits and s.notice and not on_mac and not s.field and tern.now() - (s.used_at or s.made_at) > AWAY_MS and not s.focus and not s.pop and (not s.sheet.thing or s.sheet.talk.held) then
			s.notice, s.hold = nil, true
			s.h.open_thing(one.id)
		end
	end
end

local function running(pane: number): boolean
	for _, p in tern.pane.list() do
		if p.pane == pane then
			return true
		end
	end
	return false
end

--- Where they are: "view" or "view/part".
local function place(s): string
	local view = BY_ID[s.tab]
	return if view.parts then `{s.tab}/{s.views[s.tab].part}` else s.tab
end

--- What stands below a tab: its views, and a view with parts as each of those.
local function subs(s, tab): { any }
	local list = {}
	for _, view in tab.views do
		if view.behind and not tab.all then
			continue
		elseif view.parts then
			for _, part in view.parts(s.views[view.id]) do
				table.insert(list, { at = `{view.id}/{part.id}`, label = part.label, icon = part.icon })
			end
		else
			table.insert(list, { at = view.id, label = view.label, icon = view.icon })
		end
	end
	return list
end

--- What stands on top of a tab: one word for each view, and in a second row the parts of the one they are on.
local function sub_rows(s, tab): ({ any }, { any })
	local first, second, words_of = {}, {}, {}
	local here = BY_ID[s.tab]
	for _, view in tab.views do
		if view.behind then
			continue
		end
		local word = view.under or view.label
		local on = view == here or here.behind == view.id
		if not words_of[word] then
			local news = view ~= here and view.news and view.news(s.views[view.id], s.views.requests.data)
			words_of[word] = { at = view.id, label = if news then `{word} ●` else word, on = false }
			table.insert(first, words_of[word])
		end
		words_of[word].on = words_of[word].on or on
	end
	-- A page behind another stands with the ones that go by the same name.
	local near, name = {}, here.under or here.label
	for _, view in tab.views do
		if (view.under or view.label) == name then
			table.insert(near, view)
		end
	end
	for _, sub in subs(s, if here.behind then { views = near, all = true } else tab) do
		local view = BY_ID[string.match(sub.at, "^[%w%-]+") :: string]
		if (view.under or view.label) == name then
			sub.on = sub.at == place(s)
			table.insert(second, sub)
		end
	end
	return first, second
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

--- Whether something that stood there for a while is over by the clock. It is asked for once.
local function over_due(s): boolean
	local now, left = words.now(), {}
	for _, at in s.dues do
		if at > now then
			table.insert(left, at)
		end
	end
	local over = #left < #s.dues
	s.dues = left
	return over
end

--- What a view may use. `h` belongs to one open pane.
local function helpers(s, cx)
	local h = { sign_ms = SIGN_MS, wide = true, tight = false }

	--- Draws the pane again. Left out while an answer comes in that says nothing new.
	function h.render()
		local now = tern.now()
		-- What was to go by itself goes, also when nothing else is new.
		if s.closed or (not over_due(s) and s.nothing_new and now - s.drawn_at < REDRAW_MS and now - (s.used_at or 0) > TOUCHED_MS) then
			return
		end
		cx:render()
	end

	--- What stands there only for a while: the pane is drawn again when that is over. A timer alone is not enough, as it may come
	--- while nobody is attached or everything sleeps, so each look at the server compares with the clock as well.
	function h.for_a_while(ms: number)
		table.insert(s.dues, words.now() + ms)
		tern.timer(ms + 1_000, h.render)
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

	--- Whoever made the tap that is being handled, by the number Tern gives each window and phone. Nil for a key: the server finds out
	--- whether a person did it, and only where that decides something.
	function h.hand(): number?
		return s.hand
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
		s.below[name] = { key = opts.below, up = opts.up or 0 }
		return ui.node(if opts.one then "input" else "editor", {
			key = `field-{name}`,
			text = if f then f.text else "",
			cursor = if f then f.cursor else 0,
			role = opts.role,
			placeholder = opts.placeholder,
			aria = opts.aria or opts.placeholder,
			readonly = opts.readonly,
			variant = "field",
			maxLines = opts.lines or 8,
			icon = opts.icon,
			-- Never wider than its place: Tern gives a field the width of its text, unless it may shrink.
			grow = opts.grow,
			shrink = 1,
			basis = if opts.grow then 0 else nil,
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
		compose.changed(s, name)
	end

	--- Puts something where the cursor stands, as if it was pasted there.
	function h.insert(name: string, text: string)
		local f = s.fields[name] or field.new()
		s.fields[name] = f
		field.key(f, { name = "paste", text = text })
		compose.changed(s, name)
	end

	--- Puts a text in a field that was there before they typed, so there is nothing to undo.
	function h.fill(name: string, text: string)
		s.fields[name] = field.new(text)
		s.filled[name] = text
		compose.changed(s, name)
	end

	function h.clear(name: string)
		s.fields[name] = nil
		s.unsent[name] = nil
		compose.changed(s, name)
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

	--- Scrolls the field that has the keyboard, and what is below it, over that keyboard. A field that stands at the foot is there
	--- already: then nothing moves. A talk whose end was in sight keeps to it by itself (`stick`); whoever has gone up in it stays there.
	function h.in_sight()
		if s.focus and not string.match(s.focus_id or "", "^dock%.") and not string.match(s.focus_id or "", "^layer%.sheet%.foot") then
			local below = s.below[s.focus]
			-- The field may lie in boxes of its own; what is below it stands beside those.
			local whole = s.focus_id
			for _ = 1, if below then below.up else 0 do
				whole = string.match(whole, "^(.*)%.") or whole
			end
			cx:frame({ { "reveal", if below and below.key then (string.gsub(whole, "[^.]*$", "")) .. below.key else whole, "nearest" } })
		end
	end

	--- The place to write something in, and what sends it: see `compose.luau`.
	function h.write(name: string, opts): any
		s.field = true
		return compose.draw(s, h, name, opts)
	end

	--- Sends what they wrote there to an address of the server, or to a command. `body(text)` is what goes along.
	function h.post(name: string, where: string, body: (string) -> any, after: ((any) -> ())?, about: string?)
		compose.post(s, h, name, about, function(text, done, going)
			local ask = if string.sub(where, 1, 1) == "/" then h.as_owner else h.ask
			local request = body(text)
			request.along = going
			ask(where, request, function(result, problem, _refused, gone)
				done(problem, gone, result)
			end, 60_000)
		end, after)
	end

	--- For a tap that sends by itself: what goes along from a field, or nil.
	function h.going(name: string): any?
		return along.going(s, name)
	end

	--- A picture of this Mac as Tern can draw it, or nil. It is read once.
	function h.picture(path: string): string?
		return sheet.picture(s.sheet, h, path)
	end

	--- The + and what was chosen, for a field that is not drawn by `h.write`: the row of the small pictures, then the +.
	--- With `taken` they are not kept there: it gets where they lie, as soon as one is chosen.
	function h.beside(name: string, taken: (({ string }) -> ())?): (any?, any)
		local one = along.of(s, h, name, taken)
		return along.chosen(h, one.draft, {}, function(id)
			return h.tap("along", `leave:{name}:{id}`)
		end), along.plus(one.plus, false, h.tap("along", `pick:{name}`))
	end

	--- Where the files lie that are chosen for a field.
	function h.chosen_files(name: string): { string }
		return along.files(s, name)
	end

	--- Puts files that went along back at their field, after Undo.
	function h.bring_back(name: string, files: { string })
		if #files > 0 then
			h.as_owner("/along/back", { field = name, files = tern.json.array(files) }, function(_, problem)
				if problem then
					h.toast("error", problem)
				end
			end)
		end
	end

	--- Small pictures of files that went along, for where their words stand in a field.
	function h.sent(files: { string }): any?
		return along.sent(h, files)
	end

	--- What the owner wrote, with the pictures and files that went along.
	function h.mine(text: string, style: string?): any
		local own, files = words.sent(text)
		local pictures = along.sent(h, files)
		return if not pictures then words.plain(own, style) elseif own == "" then pictures else ui.node("col", { key = "mine", gap = "sm" }, { pictures, words.plain(own, style) })
	end

	--- What is on its way from there, for the end of a talk.
	function h.posted(name: string, there: (string) -> boolean): any?
		return compose.bubble(s, h, name, there)
	end

	--- To the end of the page, where the newest of a talk stands: once it is drawn. What lies over the page moves alone. Only for when
	--- they open a talk or send something: at any other time they may have gone up in it to read.
	function h.to_end()
		if s.sheet.thing and not s.sheet.near then
			s.sheet.near = true
			h.render()
		end
		tern.timer(60, function()
			if s.closed then
				return
			elseif s.sheet.thing then
				cx:frame({ sheet.newest })
			elseif s.page then
				cx:frame({ { "scroll", `main.{s.page}`, "end" } })
			end
		end)
	end

	--- On a phone Return begins a new line. A pane so narrow is one, or as good as one.
	function h.phone(): boolean
		return cx.cols < PHONE_COLS
	end

	--- Glides to the top or the end of the page on screen. Tern takes longer the further it is, so what is far away is reached with a
	--- jump first, and only the last bit is a glide: the same short time from anywhere. Tern stops it when a finger moves the page,
	--- and jumps for whoever wants no motion; see `huskyline.mark` in pane.css.
	local function glide(to: string, at: string)
		local page = s.page
		if not page then
			return
		end
		local mark = `main.{page}.{to}`
		local function later(ms: number, work: () -> ())
			tern.timer(ms, function()
				if not s.closed and s.page == page then
					work()
				end
			end)
		end
		-- After the drawing that follows the tap, which takes its time in a long list: the jump needs a frame of its own.
		later(0, function()
			cx:frame({ { "set", mark, { role = "huskyline.mark" } }, { "reveal", `{mark}.near`, "nearest" } })
			later(NEAR_MS, function()
				cx:frame({ { "set", mark, { role = "huskyline.mark.glide" } } })
				-- A move takes the style that stood there when it came.
				later(NEAR_MS / 2, function()
					cx:frame({ { "reveal", mark, at } })
				end)
				-- Only a way up or down glides: what brings a field in sight does not.
				tern.timer(GLIDED_MS, function()
					if not s.closed and table.find(s.pages, page) then
						cx:frame({ { "set", mark, { role = "huskyline.mark" } } })
					end
				end)
			end)
		end)
	end

	function h.to_top()
		glide("way-top", "start")
	end

	--- To what is newest in a talk.
	function h.to_newest()
		glide("way-end", "end")
	end

	function h.reveal(id: string)
		cx:frame({ { "reveal", id, "start" } })
	end

	--- The page begins at this part of it, once it is drawn.
	function h.start_at(key: string)
		tern.timer(80, function()
			if s.page and not s.closed then
				h.reveal(`main.{s.page}.{key}`)
			end
		end)
	end

	--- A button that brings up a field to write in. A phone shows its keyboard only when a finger touches a field, so one that nobody
	--- sees lies over the button (tern/pane.css); the click then goes to what holds both.
	function h.raising(act: string, value: string, role: string?, label: string, opts): any
		opts.key, opts.actions = "button", { click = `{act}={value}` }
		return ui.node("col", { key = `raising-{act}`, role = role or "huskyline.raising", actions = opts.actions }, {
			ui.button(label, opts),
			ui.node("editor", { key = "raise", role = "huskyline.raise", hidden = true, text = "", aria = label }),
		})
	end

	--- Begins to write in a field a tap has just brought up. `at` is its place in the pane, by the keys above it; without a region it
	--- is on the page on screen.
	function h.start_typing(name: string, at: string)
		h.render()
		tern.timer(80, function()
			local id = if string.sub(at, 1, 5) == "dock." or string.sub(at, 1, 6) == "layer." then at else `main.{s.page}.{at}`
			s.focus, s.focus_id = name, id
			cx:frame({ { "focus", id } })
			h.in_sight()
			h.render()
		end)
	end

	--- Puts the phone's keyboard away.
	function h.stop_typing()
		if s.focus then
			s.focus = nil
			cx:frame({ { "focus", tern.json.null } })
		end
	end

	--- The way to the pages behind this one, at its end: `{ { "jobs", "Running work" } }`.
	function h.links(list: { { string } }): any
		local buttons = {}
		if TAB_OF[s.tab].id == "work" then
			table.insert(list, { "system", "System and Memory", "gear" })
		end
		for i, one in list do
			buttons[i] = ui.button(one[2], { key = `k{i}`, size = "sm", variant = "quiet", icon = one[3] or "arrow-right", actions = { click = `sub={one[1]}` } })
		end
		return ui.node("row", { key = "links", gap = "xs", wrap = true }, buttons)
	end

	--- The name of something, what is known about it, and its buttons.
	function h.heading(title: string, meta: string?, buttons: { any }?, tone: string?)
		-- A short title stays on one line, a long one keeps room for its words: where the buttons do not fit beside that, they go below.
		return ui.node("row", { key = "head", justify = "between", align = "center", gap = "sm", wrap = true }, {
			ui.node("text", { spans = { ui.span(title, if tone then `title {tone}` else "title"), ui.span(if meta and meta ~= "" then (if title == "" then meta else `   {meta}`) else "", "muted") }, grow = 1, basis = 0, min = { w = `{math.min(utf8.len(title) or 0, 20)}ch` } }),
			if buttons then ui.node("row", { key = "end", gap = "sm", wrap = true }, buttons) else nil,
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
		if told and not sentence and not buttons and (not meta or meta == "") then
			return ui.node("col", { key = "named", hidden = true }, {})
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
		return ui.node("overlay", { key = key, role = "huskyline.pop", head = { ui.span(title) }, modal = true, size = if h.wide then "sm" else 0.6, side = if h.wide then nil else "bottom", actions = { outside = "pop=" } }, {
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

	--- What is said about each thing.
	function h.talks()
		return s.sheet.talk
	end

	--- Whether a question still waits for them.
	function h.is_open(id: string): boolean
		local kind, rest = thing.of(id)
		local known = kind and kind.view and s.views[kind.view].data and BY_ID[kind.view].known(s.views[kind.view], rest)
		return known ~= nil and known ~= false and known.new == true
	end

	--- The answers were read again: Tern is told of one they have not read, and says so where they are, on the locked phone too.
	function h.told()
		notice_all()
	end

	--- For Tern: that this pane waits for them, or no longer.
	function h.status(state: string?, line: string?)
		cx:status(state, if state then { msg = naming.shown(line or ""), kind = if state == "blocked" then "question" else nil } else nil)
	end

	--- Opens a thing over the page: `{ id = "kind:id", title, files = { { kind, file or blob, label } }, at }`, see `sheet.luau`.
	function h.sheet(thing)
		h.stop_typing()
		s.pop = nil
		local under = s.sheet.thing
		if under and under.id ~= thing.id then
			under.at = s.sheet.at
			sheet.close(s.sheet, h)
			table.insert(s.sheet.before, under)
		end
		sheet.open(s.sheet, h, thing)
		s.sheet.talk.held, s.hold = s.hold, nil
		h.render()
	end

	--- The card of a thing and its title.
	local function card_of(id: string): (any?, string?)
		local kind, rest = thing.of(id)
		if not kind then
			return nil
		elseif not kind.view then
			if not s.look.shape then
				if not s.look.asked then
					s.look.asked = true
					look_at.load(s.look, h, h.render)
				end
				return if s.look.problem then nil else thing.waits(id)
			end
			local known, still = look_at.known(s.look, h, rest)
			if not known then
				return nil
			end
			return thing.card(id, known, h.tap("show", rest), still), known.title
		end
		local vs = s.views[kind.view]
		if not vs.data then
			-- Read ahead, but it may be needed before its turn. What could not be read is not there.
			if not s.tried[kind.view] then
				h.reload(kind.view)
			end
			return if s.problems[kind.view] then nil else thing.waits(id)
		end
		local known = BY_ID[kind.view].known(vs, rest)
		if not known then
			return nil
		end
		known.new = known.new or talk.new_in(s.sheet.talk, id)
		return thing.card(id, known, `thing={id}`), known.title
	end

	--- The small card of a thing, for wherever it is named. Nil when it is gone, or is none.
	function h.card(id: string): any?
		return (card_of(id))
	end

	--- What the lead wrote, with each thing it names in it, as in [[request:r-000002]], by its title there and as a card below. `plain`
	--- draws it without Markdown.
	function h.said(text: string, plain: boolean?): any
		local cards, titles = {}, {}
		local shown = string.gsub(text, "%[%[(%l+:[^%[%]\n]+)%]%]", function(id)
			if not thing.of(id) then
				return nil
			elseif titles[id] == nil then
				local card, title = card_of(id)
				table.insert(cards, card)
				-- What is gone has a name no more, and its number says nothing to them.
				titles[id] = title or (if card then "…" else "something that is gone")
			end
			return if plain then titles[id] else (string.gsub(titles[id], "[%p]", "\\%0"))
		end)
		local drawn = if plain then words.plain(shown) else words.markdown(shown)
		return if #cards > 0 then ui.node("col", { key = "named", gap = "sm" }, { drawn, table.unpack(cards) }) else drawn
	end

	--- Opens what such a card names: over the page with its talk, or its page when there is no talk of it.
	function h.open_thing(id: string)
		local kind, rest = thing.of(id)
		if not kind then
			return
		elseif not kind.view then
			look_at.load(s.look, h, function()
				if look_at.known(s.look, h, rest) then
					look_at.tap(s.look, h, rest)
				else
					-- A picture of an idea, or one that is gone: its talk is still there.
					h.sheet({ id = id, title = "", files = {} })
				end
			end)
		elseif kind.talk then
			local vs = s.views[kind.view]
			if not vs.data then
				h.reload(kind.view)
			end
			local known = vs.data and BY_ID[kind.view].known(vs, rest)
			local above, opened = BY_ID[kind.view].above, BY_ID[kind.view].opened
			h.sheet({ id = id, title = known and known.title or "", files = {}, page = if kind.talk ~= "" then kind.talk else nil, top = opened and opened(vs, h, rest), above = above and function()
				return above(vs, h, rest)
			end })
		else
			h.go(kind.view, rest)
		end
	end

	--- The way to the talk of a thing from where all else about it stands.
	function h.talk_button(id: string): any
		local new = talk.new_in(s.sheet.talk, id)
		return ui.button(if new then "The lead answered" else "Talk about it", { key = "talk", size = "sm", icon = "message", variant = if new then "primary" else nil, actions = { click = `thing={id}` } })
	end

	--- Whether a thing is open over the page, or under what was opened from inside it.
	function h.is_opened(id: string): boolean
		if s.sheet.thing and s.sheet.thing.id == id then
			return true
		end
		for _, one in s.sheet.before do
			if one.id == id then
				return true
			end
		end
		return false
	end

	--- The pictures that were read already.
	function h.sheets()
		return s.sheet
	end

	function h.show_pop(name: string)
		s.pop = name
	end

	function h.close_pop()
		s.pop = nil
	end

	--- The button that reads a page again.
	function h.refresh()
		return ui.button("Read it anew", { key = "refresh", icon = "repeat", busy = s.loading[s.tab] ~= nil and s.asked, actions = { click = "refresh" } })
	end

	--- Asks once more before `go` runs.
	function h.confirm(question: string, detail: string, label: string, go: () -> ())
		s.confirm = { question = question, detail = detail, label = label, go = go }
	end

	--- Offers to take back what one tap did. What it gives takes the offer away again, when the tap came to nothing.
	function h.offer_undo(text: string, undo: () -> ()): () -> ()
		local offer = { text = text, undo = undo, at = words.now() }
		s.offer = offer
		h.for_a_while(SIGN_MS)
		h.for_a_while(UNDO_MS)
		return function()
			if s.offer == offer then
				s.offer = nil
			end
		end
	end

	--- Whether a fold is open, remembered while the pane lives. `children` may be a function, which is asked only for one that is open.
	function h.fold(key: string, head: string, children: { any } | (() -> { any }))
		return ui.node("section", { key = `fold-{key}`, head = { ui.span(head, "muted") }, collapsible = true, collapsed = not s.folds[key] }, if not s.folds[key] then {} elseif type(children) == "function" then children() else children)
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

	--- Looks for something in one view alone.
	function h.seek(id: string, text: string)
		BY_ID[id].find(s.views[id], h, text)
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
		local view = BY_ID[id]
		return view.count and view.count(s.views[id]) or 0
	end

	--- The views behind this one.
	function h.behind(): { any }
		local list = {}
		for _, view in VIEWS do
			if view.behind == s.tab then
				table.insert(list, view)
			end
		end
		return list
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
	talk.load(s.sheet.talk, h)
	if asked then
		leads.load(s.leads, h)
	end
	if BY_ID[s.tab].talk then
		-- Who works stands beside it.
		h.reload("agents")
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
	local empty = not s.loaded[load.id]
	s.tries = if load.coming or empty then (s.tries or 0) + 1 else 0
	if load.coming and h.visible() then
		look_in(s, h, math.min(BY_ID[s.tab].every or LOOK_MS, SOON_MS * 2 ^ (s.tries - 1)))
	elseif empty and not BY_ID[load.id].lost and s.tries <= FIRST_TRIES then
		-- The page alone, and only once the last question has its answer: one that hangs must not get a row of them. The Chat page asks by itself.
		tern.timer(FIRST_MS, function()
			if s.tab == load.id and not s.loaded[load.id] and not s.closed then
				h.reload(load.id)
			end
		end)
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
		s.offer = nil
		s.tab = tab
		s.last[TAB_OF[tab].id] = tab
		s.tries = 0
		s.since = if s.loaded[tab] then nil else { id = tab, at = tern.now() }
		h.starts_again()
		look(s, h)
	end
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
		elseif view.lost then
			return view.lost(vs)
		end
		return { ui.node("empty", { key = "body", icon = "warn", tone = "error", title = "Huskyline is not responding", text = problem }, {
			ui.button("Start it", { busy = s.starting, actions = { click = "start" } }),
		}) }
	end
	local nodes = view.view(vs, h)
	if s.aged[view.id] and not problem then
		table.insert(nodes, 1, words.muted(`This is from {words.ago(s.aged[view.id])}.`))
	end
	if problem and not view.lost then
		table.insert(nodes, 1, ui.text({ ui.span("No connection to Huskyline, so this may be old. What you type is kept.", "warning") }))
	end
	return nodes
end

--- A page that cannot be drawn is told to the lead once, and to Tern's log each time it is another fault.
local told: { [string]: boolean } = {}
local function fault(s, h, what: string, why: any)
	local text = `{what}: {why}`
	if told[text] then
		return
	end
	told[text] = true
	tern.log.warn(`plugin handler failed, and the pane went on: {text}`)
	h.as_owner("/owner/page-fault", { page = BY_ID[s.tab].title, text = string.sub(text, 1, 1500) }, function() end)
end

--- What a page says of itself. One with a fault says nothing, and the others stay as they are.
local function asked(s, h, view, name: string): any
	if not view[name] then
		return nil
	end
	local ok, value = pcall(view[name], s.views[view.id], h)
	if not ok then
		fault(s, h, `{view.id}.{name}`, value)
	end
	return if ok then value else nil
end

--- How much waits for them in the views of a tab.
local function waiting(s, h, tab): number
	local n = 0
	for _, view in tab.views do
		n += asked(s, h, view, "count") or 0
	end
	return n
end

--- The tabs, the same on every screen and always all in sight: an icon with its count over a word. Each takes an equal part of
--- the width, whoever looks, so none can push another off the screen. They stand on top, and on a phone in the bar at the bottom
--- instead: both are always there, and `pane.css` shows the one for the screen it is on.
local function tab_row(s, h, bar: boolean, tight: boolean): any
	local nodes, now = {}, TAB_OF[s.tab]
	for _, tab in TABS do
		if tab.gear then
			continue
		end
		local on, n = tab == now, if #tab.views == 0 then leads.waits(s.leads) else waiting(s, h, tab)
		table.insert(nodes, ui.node("col", { key = tab.id, role = if on then "huskyline.tab.on" else nil, grow = if tight and on then 2 else 1, basis = 0, align = "center", gap = "none", title = tab.label, aria = if n > 0 then `{tab.label}, {n} for you` else tab.label, actions = { click = if #tab.views == 0 then leads.click(s.leads, h) else `tab={tab.id}` } }, words.nodes(
			ui.node("row", { key = "top", gap = "xs", align = "center", justify = "center", min = { h = "1lines" } }, words.nodes(
				ui.node("icon", { name = tab.icon, tone = if on then "accent" else "muted" }),
				if n > 0 then words.plain(if n > 99 then "99+" else tostring(n), "accent strong") else nil
			)),
			if on or not tight then ui.node("text", { key = "word", spans = { ui.span(tab.label, if on then "accent" else "muted") }, lines = 1 }) else nil
		)))
	end
	if bar then
		return ui.node("row", { key = "bar", role = "huskyline.bar", hidden = true, gap = "none", align = "start" }, nodes)
	end
	return ui.node("row", { key = "tabs", role = "huskyline.tabs", gap = "none", align = "start", max = { w = "110ch" } }, nodes)
end

--- To the page this one lies behind.
local function back(s): any
	local behind = BY_ID[s.tab].behind
	return ui.button(BY_ID[behind].label, { key = "back", size = "sm", icon = "arrow-left", variant = "quiet", actions = { click = `sub={behind}` } })
end

--- The one line above every page: where they are, and at its end looking for something and the gear.
local function head_row(s, h): any
	local tab = TAB_OF[s.tab]
	local view = BY_ID[s.tab]
	-- What is opened inside a page has a way back of its own.
	local back_to = view.behind and not (view.inner and view.inner(s.views[view.id]))
	local first = sub_rows(s, tab)
	local buttons = {}
	for i, sub in if #first > 1 then first else {} do
		buttons[i] = ui.button(sub.label, { key = `s{i}`, size = "sm", variant = "quiet", on = sub.on, actions = { click = `sub={sub.at}` } })
	end
	if view.talk then
		table.insert(buttons, beside.word(s.views.agents, h.side))
	end
	local n = waiting(s, h, SYSTEM)
	return ui.node("row", { key = "top", role = "huskyline.head", gap = "sm", align = "start", justify = "between" }, {
		-- They wrap: a strip would cut off what does not fit on a phone, and a list to open would cost a second tap.
		if #buttons == 0 and back_to then ui.node("row", { key = "way", grow = 1, basis = 0 }, { back(s) }) elseif #buttons > 0 then ui.node("row", { key = "subs", gap = "xs", wrap = true, grow = 1, basis = 0 }, buttons) else ui.node("text", { key = "title", spans = { ui.span(if tab.id == "today" then `{os.date("%A, %B")} {os.date("*t").day}` else tab.label, "strong") }, lines = 1, grow = 1, basis = 0 }),
		ui.node("row", { key = "end", gap = "xs", align = "center" }, {
			ui.button("", { key = "help", icon = "more", variant = "quiet", title = "What is this page? Read it anew", aria = "What is this page? Read it anew", actions = { click = "pop=help" } }),
			h.raising("line", "open:", nil, "", { icon = "search", variant = "quiet", title = "Find something, or tell the lead", aria = "Find something, or tell the lead" }),
			ui.node("col", { key = "system", role = "huskyline.gear" }, words.nodes(
				ui.button("", { key = "gear", icon = SYSTEM.icon, variant = "quiet", title = "System", aria = if n > 0 then `System, {n} for you` else "System", on = tab == SYSTEM, actions = { click = "sub=system" } }),
				if n > 0 then ui.node("text", { key = "dot", role = "huskyline.dot", spans = { ui.span("●", "warning") } }) else nil
			)),
		}),
	})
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

--- While they write on a phone, Tern puts the keyboard away as soon as a finger moves on anything that takes no typing. So a field
--- nobody sees lies behind the page: a drag on it scrolls and the keyboard stays, a tap on it puts the keyboard away.
local function page_under(): any
	return ui.node("col", { key = "page-under", role = "huskyline.behind.page", hidden = true, actions = { click = "dismiss" } }, { ui.node("editor", { key = "catch", role = "huskyline.catch", text = "", aria = "The page" }) })
end

--- What Tern lets a finger drag without putting the phone's keyboard away is only a field. So while they write, a field nobody sees
--- lies over each thing that can be tapped as well: a drag scrolls, and a tap is still that thing's.
local TAPPED = { card = true, col = true, row = true }
local function under_finger(nodes: { any })
	for _, node in nodes do
		if node.c then
			under_finger(node.c)
		end
		local on = node.p and node.p.actions
		-- What was said in a talk is read more than tapped: there a tap is one beside the field.
		if on and TAPPED[node.k] and on.click and node.p.role ~= "huskyline.said" and node.p.role ~= "huskyline.behind.page" then
			node.c = node.c or {}
			table.insert(node.c, ui.node("editor", { key = "catch", role = "huskyline.catch.tap", text = "", aria = "Open it" }))
		end
	end
end

--- The page on screen, which scrolls by itself. Those they were on before stay as they were, unseen: Tern keeps the place in
--- them, and one that is shown again stands where they left it. One that may hold something private stays only as an empty box.
local function pages(s, key: string, content: { any }, private: boolean?, report: boolean?, talk: string?): { any }
	-- One that was open over a list is not kept.
	for i = #s.pages, 1, -1 do
		if s.pages[i] ~= key and string.find(s.pages[i], "-in-", 1, true) then
			s.kept[table.remove(s.pages, i)] = nil
		end
	end
	if not table.find(s.pages, key) then
		table.insert(s.pages, key)
	end
	s.page = key
	s.talks[key] = talk
	-- Once they wrote on a page these stay: taken away under a finger, they would take its tap along.
	s.wrote[key] = s.wrote[key] or s.focus ~= nil
	if s.wrote[key] then
		under_finger(content)
	end
	table.insert(content, 1, page_under())
	-- Where a way up or down ends, and how near to it the page jumps first.
	table.insert(content, 1, ui.node("col", { key = "way-top", role = "huskyline.mark" }, { ui.el("i", { key = "near", role = "huskyline.near" }) }))
	table.insert(content, ui.node("col", { key = "way-end", role = "huskyline.mark" }, { ui.el("i", { key = "near", role = "huskyline.near.end" }) }))
	s.kept[key] = if private then {} else content
	local boxes = {}
	for i, known in s.pages do
		boxes[i] = ui.node("scroll", { key = known, role = "huskyline.page", gap = "lg", report = report == true, stick = if s.talks[known] then "end" else nil, pinned = if s.talks[known] == "loose" then false else nil, noun = if s.talks[known] then "message" else nil, hidden = known ~= key }, if known == key then content else s.kept[known])
	end
	return boxes
end

--- Around every page: the one way to the top. Where it stands and when is a matter of the style sheet alone (`huskyline.up` in pane.css),
--- as Tern tells a program where a page is only once it rests.
local function framed(nodes: { any }): any
	table.insert(nodes, ui.node("col", { key = "up", role = "huskyline.up" }, {
		ui.node("col", { key = "shown", role = "huskyline.up.shown" }, { ui.button("", { key = "button", icon = "arrow-up", title = "To the top", aria = "To the top", actions = { click = "top" } }) }),
	}))
	return ui.node("col", {}, nodes)
end

--- The parts of a page, in a row at its top.
local function in_subs(s, view): any?
	local _, second = sub_rows(s, TAB_OF[s.tab])
	local buttons = {}
	for i, sub in if #second > 1 then second else {} do
		buttons[i] = ui.button(sub.label, { key = `s{i}`, size = "sm", variant = "quiet", icon = sub.icon, on = sub.on, actions = { click = `sub={sub.at}` } })
	end
	if view.behind and #(sub_rows(s, TAB_OF[s.tab])) > 1 then
		table.insert(buttons, 1, back(s))
	end
	return if #buttons > 0 then ui.node("row", { key = "in-subs", role = if view.behind then "huskyline.stay" else nil, gap = "xs", wrap = true }, buttons) else nil
end

--- What stands in place of a page with a fault: the tabs, the head and one sentence. It is tried again with every news.
local function without(s, h, cx)
	return {
		main = framed({ tab_row(s, h, false, h.tight), head_row(s, h), table.unpack(pages(s, "fault", words.nodes(in_subs(s, BY_ID[s.tab]), ui.node("empty", {
			key = "fault", icon = "warn", tone = "warning", title = "This page has a fault", text = "It is being looked at. The other pages work, and what you typed is kept.",
		}, { ui.button("Try again", { icon = "repeat", actions = { click = "refresh" } }) })), true)) }),
		dock = ui.node("col", { gap = "sm" }, { tab_row(s, h, true, false) }),
	}
end

local function draw(s, h, cx)
	s.drawn_at = tern.now()
	s.phone, s.field = cx.cols < PHONE_COLS, false
	h.wide = passed(s, h, "wide", cx.cols, WIDE_COLS)
	h.side = passed(s, h, "side", cx.cols, SIDE_COLS)
	local view = BY_ID[s.tab]
	h.tight = not passed(s, h, "word", cx.cols, TIGHT_COLS)
	local main = { tab_row(s, h, false, h.tight), head_row(s, h), table.unpack(line.asks(s.line, h)) }
	local content = {}
	local now = place(s)
	local parts = in_subs(s, view)
	if parts then
		-- The way back stays, however far down they are.
		table.insert(if view.behind then main else content, parts)
	end
	local way_back = view.way_back and view.way_back(s.views[view.id], h)
	if way_back then
		table.insert(main, way_back)
	end
	local layer
	if s.sheet.thing then
		layer = ui.col({ sheet.draw(s.sheet, h, page_under()) })
		s.wrote.sheet = s.wrote.sheet or s.focus ~= nil
		if s.wrote.sheet then
			under_finger(layer.c)
		end
	elseif s.pop == "help" then
		layer = ui.col({ about.pop(now, view.title, h, view.more and view.more(s.views[view.id], h)) })
	elseif s.pop == "sample" then
		layer = ui.col({ starts.sample(s.starts, h) })
	elseif s.pop == "leads" then
		layer = ui.col({ leads.pop(s.leads, h) })
	elseif s.pop == "working" then
		layer = ui.col({ beside.pop(s.views.agents, h) })
	elseif s.pop == "view" and view.pop then
		layer = ui.col({ view.pop(s.views[view.id], h) })
	end
	local found = line.results(s.line, h)
	if found then
		return { layer = layer, main = framed({ main[1], main[2], table.unpack(pages(s, "found", { ui.node("col", { key = "all", gap = "lg", max = { w = "110ch" } }, found) })) }) }
	end
	local nodes, start = body(s, h, view), starts.card(s.starts, h, view.id)
	if start then
		-- Below what the page is for, where it has such a line.
		table.insert(nodes, if #nodes > 1 then 2 else 1, start)
	end
	table.move(nodes, 1, #nodes, #content + 1, content)
	-- What is opened over a list is a page of its own, so the list stands where it was when they come back.
	local inner = view.inner and view.inner(s.views[view.id])
	local key = string.gsub(place(s), "/", "-")
	-- In front of the page and not in it, so that it stays however long the talk is.
	if view.talk and h.side then
		table.insert(main, beside.column(s.views.agents))
	end
	for _, box in pages(s, if inner then `{key}-in-{string.gsub(inner, "%W", "-")}` else key, content, view.private, view.scrolled ~= nil, if view.talks then view.talks(s.views[view.id]) elseif view.talk and not inner then "end" else nil) do
		table.insert(main, box)
	end
	local foot = if view.foot and s.views[view.id].data then view.foot(s.views[view.id], h) else nil
	if foot then
		table.insert(main, foot)
	end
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
	local stood = if s.offer then words.now() - s.offer.at else 0
	if stood >= UNDO_MS then
		s.offer = nil
	end
	if s.offer then
		local full = stood < SIGN_MS
		table.insert(dock, 1, ui.node("row", { key = "undo", gap = "sm", justify = if full then "between" else "end", align = "center", actions = { swipe = { left = "unsign", right = "unsign" } } }, words.nodes(
			if full then ui.node("text", { key = "what", spans = { ui.span(s.offer.text, "strong") }, grow = 1, basis = 0 }) else nil,
			ui.button("Undo", { icon = "undo", size = if full then nil else "sm", actions = { click = h.tap("undo") } }),
			if full then ui.button("", { key = "none", icon = "x", variant = "quiet", title = "Close", aria = "Close", actions = { click = "unsign" } }) else nil
		)))
	end
	table.insert(dock, tab_row(s, h, true, false))
	return { layer = layer, main = if view.talk then ui.node("col", {}, main) else framed(main), dock = ui.node("col", { gap = "sm" }, dock) }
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
		-- A card they threw is the one they had in their hand, wherever it stood. And nothing on the page moves what lies over it.
		-- What they wrote on the Chat page goes at once: it decides nothing, and a "stop" has to arrive.
		if verb ~= "throw" and verb ~= "sheet" and verb ~= "say" and s.moved[id] and tern.now() - s.moved[id] < MOVED_MS then
			return
		end
	end
	if verb == "resend" then
		if s.posts[arg] and s.posts[arg].failed then
			s.posts[arg].again()
		end
		return
	elseif verb == "line" then
		line.tap(s.line, h, arg)
		return
	elseif verb == "along" then
		along.tap(s, h, arg)
		return
	elseif verb == "leadchat" then
		leads.tap(s.leads, h, arg)
		return
	elseif verb == "sheet" then
		sheet.tap(s.sheet, h, arg)
		return
	elseif verb == "talk" then
		sheet.say(s.sheet, h, arg)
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
	talk.here(s.sheet.talk, h)
	s.hand = if ev.ev == "action" then ev.client else nil
	local name = type(ev.id) == "string" and string.match(ev.id, "field%-([%w%-_]+)$")
	if ev.ev == "focus" and name then
		s.focus, s.focus_id = name, ev.id
		cx:frame({ { "focus", ev.id } })
		h.in_sight()
		if h.phone() and sheet.at_top(s.sheet) then
			h.to_end()
		end
	elseif ev.ev == "edit" and name then
		s.fields[name] = s.fields[name] or field.new()
		field.edit(s.fields[name], ev)
		compose.changed(s, name)
	elseif ev.ev == "undo" and name and s.fields[name] then
		field.undo(s.fields[name])
		compose.changed(s, name)
	elseif ev.ev == "action" and ev.act == "dismiss" then
		s.focus = nil
		cx:frame({ { "focus", tern.json.null } })
	elseif ev.ev == "action" and ev.act == "unsend" then
		compose.back(s, h, ev.value or "")
	elseif ev.ev == "action" and ev.act == "unsign" then
		s.offer = nil
	elseif ev.ev == "action" and ev.act == "sentfile" then
		along.open(h, ev.value or "")
	elseif ev.ev == "action" and ev.act == "top" then
		h.to_top()
	elseif ev.ev == "action" and ev.act == "tab" then
		for _, tab in TABS do
			if tab.id == ev.value and tab == TAB_OF[s.tab] then
				-- What is newest in a talk stands at its end.
				if BY_ID[s.tab].talk then
					h.to_newest()
				else
					h.to_top()
				end
			elseif tab.id == ev.value then
				show(s, h, s.last[tab.id] or tab.views[1].id)
				remember(s)
			end
		end
	elseif ev.ev == "scroll" and ev.id == "layer.sheet.body" and type(ev.value) == "table" then
		if sheet.scrolled(s.sheet, ev.value) then
			h.render()
		end
	elseif ev.ev == "scroll" and s.page and ev.id == `main.{s.page}` and type(ev.value) == "table" then
		local view = BY_ID[s.tab]
		if view.scrolled then
			view.scrolled(s.views[view.id], ev.value.top, ev.value)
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
	elseif ev.ev == "action" and ev.act == "thing" then
		h.open_thing(ev.value or "")
		remember(s)
	elseif ev.ev == "action" and ev.act == "page" then
		local kind, rest = thing.of(ev.value or "")
		if kind and kind.view then
			h.stop_typing()
			sheet.close(s.sheet, h)
			s.sheet.before = {}
			h.go(kind.view, rest)
			remember(s)
		end
	elseif ev.ev == "action" and ev.act == "lookchange" then
		look_at.change(s.look, h, ev.value or "")
	elseif ev.ev == "action" and ev.act == "worker" then
		BY_ID.agents.act(s.views.agents, h, "open", ev.value or "")
	elseif ev.ev == "action" and ev.act == "block" then
		BY_ID.subjects.block(s.views.subjects, h, ev.value or "")
	elseif ev.ev == "action" and ev.act == "sheet" then
		sheet.act(s.sheet, h, ev.value or "")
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
		if ev.value == place(s) then
			h.to_top()
		else
			go(s, h, ev.value or "")
			remember(s)
		end
	elseif ev.ev == "action" and ev.act == "cancel" then
		s.confirm = nil
	elseif ev.ev == "action" and ev.act == "refresh" then
		s.pop = nil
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
	talk.here(s.sheet.talk, h)
	s.hand = nil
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
		local writer = s.writers[s.focus]
		-- What decides nothing is sent with Return, as in every chat; Shift and Return is a new line. On a phone it always is one.
		if key.name == "enter" and not key.shift and writer and not writer.tap and not writer.off and not h.phone() then
			if writer.verb == "talk" then
				sheet.say(s.sheet, h, writer.arg)
			else
				view.tap(s.views[view.id], h, writer.verb, writer.arg or "")
			end
			return true
		end
		if key.name == "paste" and view.paste and view.paste(s.views[view.id], h, s.focus, key.text or "") then
			return true
		elseif key.name == "paste" and along.field(s, s.focus) and along.paste(h, "/along/attach", s.focus, key.text or "", { field = s.focus }) then
			return true
		end
		local f = s.fields[s.focus] or field.new()
		s.fields[s.focus] = f
		if field.key(f, key) then
			compose.changed(s, s.focus)
			h.in_sight()
			return true
		end
		return false
	end
	-- Files that are dropped come like this too, wherever the cursor is.
	local near = if key.name == "paste" and not s.pop then along.field(s) else nil
	if near and along.paste(h, "/along/attach", near, key.text or "", { field = near }) then
		return true
	end
	if s.sheet.thing then
		sheet.key(s.sheet, h, key.name)
		return true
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
		if tab.views[1] then
			show(s, h, s.last[tab.id] or tab.views[1].id)
		else
			-- The chat is a tap's to open.
			local next_one = TABS[(at - 1 + (if key.shift then -2 else 2)) % #TABS + 1]
			show(s, h, s.last[next_one.id] or next_one.views[1].id)
		end
		return true
	elseif key.name == "[" or key.name == "]" then
		local list, now = subs(s, TAB_OF[s.tab]), place(s)
		if BY_ID[s.tab].behind then
			local _, near = sub_rows(s, TAB_OF[s.tab])
			list = near
		end
		for i, sub in list do
			if sub.at == now then
				go(s, h, list[(i - 1 + (if key.name == "[" then -1 else 1)) % #list + 1].at)
				break
			end
		end
		return true
	elseif key.name == "escape" and s.line.open then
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
	-- Files that are dropped come like this too, wherever the cursor is.
	if key.name == "paste" and view.paste and view.paste(s.views[view.id], h, nil, key.text or "") then
		return true
	end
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
				pane = cx.pane, made_at = tern.now(),
				pages = {},
				kept = {},
				tab = if BY_ID[saved.tab] then saved.tab else first or "today",
				last = saved.last or {},
				views = {},
				fields = {},
				writers = {},
				posts = {},
				talks = {},
				wrote = {},
				filled = {}, unsent = {}, along = along.new(),
				dirty = {},
				line = line.new(),
				leads = leads.new(),
				starts = starts.new(),
				look = look_at.new(),
				sheet = sheet.new(),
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
				dues = {},
				secret = server.secret_word(tostring(cx.pane)),
			}
			for name, text in saved.fields or {} do
				s.fields[name] = field.new(text)
			end
			compose.load(s)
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
			local n = asked(s, s.h, view, "count")
			return naming.shown(if n and n > 0 then `{view.title} · {n}` else view.title)
		end,
		view = function(s, cx)
			-- The one place that keeps a fault of one page from taking all of them.
			local ok, drawn = xpcall(draw, function(why)
				return `{why}\n{debug.traceback()}`
			end, s, s.h, cx)
			if not ok then
				fault(s, s.h, place(s), drawn)
				drawn = without(s, s.h, cx)
			end
			for _, region in { "layer", "main", "dock" } do
				naming.view(drawn[region])
			end
			return drawn
		end,
		event = function(s, ev, cx)
			local ok, why = pcall(on_event, s, s.h, ev, cx)
			if not ok then
				fault(s, s.h, `A tap on {place(s)}`, why)
				s.h.toast("error", "That did not work. It is a fault here, and it is being looked at.")
				s.h.render()
			end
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
			compose.write(s)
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

--- Files that were dropped on a pane's edge, where Tern would open them beside it. They go where those go that land in its middle.
function shell.dropped(pane: number, paths: { string })
	local s = instances[pane]
	if not s then
		return
	end
	local escaped = {}
	for i, path in paths do
		escaped[i] = string.gsub(path, "[ \t\\'\"]", "\\%0")
	end
	local text = table.concat(escaped, " ")
	s.used_at = tern.now()
	local view = BY_ID[s.tab]
	local near, several = along.field(s, s.focus)
	if not near then
		near, several = along.field(s)
	end
	if near then
		along.paste(s.h, "/along/attach", near, text, { field = near })
	elseif several or s.sheet.thing or not view.paste or not view.paste(s.views[view.id], s.h, nil, text) then
		s.h.toast("info", if several then "Tap the field it belongs to first, then drop it again." else "Nothing here takes a file. Drop it on a talk.")
	end
	s.h.render()
end

--- Some window began or stopped showing panes. Whoever goes to a tab where one of them stands may have tapped Tern's notice, which does not say
--- so: an answer that needs them opens there, once, unless they are at something. A pane they saw already opens nothing when it gets the
--- keyboard: they come to write, or drop a picture there.
function shell.windows_changed()
	for pane, s in instances do
		local seen = is_visible(pane)
		if seen and not s.seen then
			local id = s.notice
			s.notice = nil
			if id and not s.sheet.thing and not s.focus and not s.pop then
				s.h.open_thing(id)
			end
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
