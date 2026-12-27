-- "Ideas": what nobody has decided yet, all of it on one wall to look through. A tap opens one, and then it is a small document with
-- a talk beside it, and what they can say to it. Whoever feels like it goes through them one by one. The rules are the server's (src/ideas.mjs): a Go makes a request, and permits building and trying.

local ui = tern.ui
local about = require("./about")
local pictures = require("./pictures")
local words = require("./words")

local ALL = "All"
local WAY = { "Spark", "Talk", "Go", "Being built", "Out" }
local ACTS = { yes = "Go", more = "Tell me more", later = "Later", no = "No thanks" }
local SPARK = "This gives me another idea"
local ALONG = "What you wrote goes along"
local BEGIN = { "What if ", "It annoys me that ", "People would love " }
--- What is over, folded away.
local FOLDED = { { "later", "Later" }, { "no", "No thanks" } }
local PLACES = { { "", "All" }, { "talk", "Undecided" }, { "built", "Being built" }, { "live", "Finished" } }
local PLACE = { new = "talk", talking = "talk", yes = "built", trying = "built", live = "live" }
local RANK = { new = 2, talking = 3, yes = 4, trying = 4, live = 5, later = 6, no = 7 }
--- Back from an idea the wall stands as they left it, also when what they read there would have moved it.
local HOLD_MS = 10 * 60 * 1000
--- How long a card says that something arrived.
local TOLD_MS = 6_000
--- And how long the question about the old idea stands, after another one came out of it.
local ASK_MS = 60_000

local ideas = { id = "ideas", label = "Ideas", title = "Ideas", every = 4_000 }

function ideas.new(saved)
	return { open = saved and saved.open, project = saved and saved.project or "", place = saved and saved.place or "", through = saved and saved.through, where = {}, busy = {}, since = {}, kept = {}, way = "next" }
end

function ideas.save(vs)
	return { open = vs.open, project = vs.project, place = vs.place, through = vs.through }
end

function ideas.inner(vs): string?
	return vs.open or (if vs.through then "through" else nil)
end

--- Only answers to what they said themselves. An idea that waits is no debt.
function ideas.count(vs): number?
	local n = 0
	for _, idea in if vs.data then vs.data.ideas else {} do
		n += if idea.answered and idea.stage ~= "no" and idea.stage ~= "later" then 1 else 0
	end
	return n
end

local function find(vs, id: string?): any
	for _, idea in if vs.data then vs.data.ideas else {} do
		if idea.id == id then
			return idea
		end
	end
	return nil
end

--- The open one in full, or an older version of it.
local function load_one(vs, h, done)
	local id, version = vs.open, vs.version
	if not id then
		done(nil)
		return
	end
	h.ask("ideaOne", { id = id, version = version }, function(one, problem, refused)
		if vs.open == id and vs.version == version then
			if one then
				vs.one = one
			elseif refused then
				vs.open, vs.version = nil, nil
			end
		end
		done(if refused then nil else problem)
	end)
end

function ideas.load(vs, h, done)
	h.ask("ideas", {}, function(data, problem)
		if data then
			vs.data = data
		end
		if problem then
			done(problem)
		else
			load_one(vs, h, done)
		end
	end)
end

local function send(vs, h, name: string, body: any, after)
	if vs.busy[name] then
		return
	end
	vs.busy[name] = true
	h.as_owner(`/ideas/{name}`, body, function(result, problem, _refused, gone)
		vs.busy[name] = nil
		if problem then
			h.toast("error", if gone then "Not sent: no connection. What you wrote is kept. Tap again." else problem)
		elseif after then
			after(result)
		end
		h.reload("ideas")
		h.render()
	end, 60_000)
end

--- They have read what is there. What was new stays marked as long as the page is open.
local function read(vs, h, id: string, opening: boolean)
	h.as_owner("/ideas/seen", { id = id }, function(result)
		if result and opening then
			vs.since[id] = result.was
		end
		h.reload("ideas")
	end)
end

local function open(vs, h, id: string)
	if vs.made then
		vs.made.at = 0
	end
	vs.open, vs.version, vs.about, vs.pen, vs.drawn, vs.choosing, vs.times = id, nil, nil, nil, nil, nil, nil
	vs.spark, vs.message, vs.sparked = nil, nil, nil
	vs.far, vs.read_to = false, nil
	if vs.one and vs.one.id ~= id then
		vs.one = nil
	end
	load_one(vs, h, h.render)
end

local function mine(vs, idea): boolean
	return vs.project == "" or table.find(idea.projects, vs.project) ~= nil or (vs.project ~= "?" and idea.projects[1] == ALL)
end

--- Those that wait for a word of theirs, the best first.
local function deck_of(vs): { any }
	local list = {}
	for _, idea in vs.data.ideas do
		if idea.forYou and mine(vs, idea) then
			table.insert(list, idea)
		end
	end
	return list
end

local function at_of(vs, list): number
	for i, idea in list do
		if idea.id == vs.at then
			return i
		end
	end
	return 1
end

local function whose(idea): string
	local names = if #idea.projects == 0 then "No project yet" elseif idea.projects[1] == ALL then "All projects" else table.concat(idea.projects, ", ")
	return words.dots({ names, if idea.by == "owner" then "your idea" else "from the lead", if idea.size then `{idea.size} piece of work` else nil }, 3)
end

--- How far on its way it is. The words say it as well, for whoever does not see the line.
local function way(idea, large: boolean): any
	local step = idea.step_ + 1
	local parts = {}
	for i, word in WAY do
		parts[i] = ui.el("span", { class = if i < step then "huskyline-step on" elseif i == step then "huskyline-step on now" else "huskyline-step" }, words.nodes(
			ui.el("i", { class = "huskyline-bar" }),
			if large then ui.el("b", { class = "huskyline-word", text = word }) else nil
		))
	end
	return ui.node("col", { key = "way", gap = "xs" }, words.nodes(
		ui.el("div", { key = "line", class = "huskyline-way", aria = `{WAY[step]}, step {step} of {#WAY}` }, parts),
		if large then nil else words.muted(idea.label)
	))
end

local function figure(vs, h, idea): any
	if idea.drawn then
		return ui.node("md", { key = "drawing", role = "huskyline.figure", text = idea.drawn })
	end
	local node = idea.picture and pictures.show(vs.kept, h, idea.picture.still)
	if node then
		node.p.alt = idea.picture.label
	end
	return node
end

local function badges(idea): { any }
	return words.nodes(
		if idea.unread > 0 then ui.badge("New answer", "accent") else nil,
		if idea.against then ui.badge("Against the grain", "warning") else nil
	)
end

local function dates(): { { label: string, at: string? } }
	local now = os.date("*t")
	local function after(days: number, months: number): string
		return os.date("%Y-%m-%dT09:00:00", os.time({ year = now.year, month = now.month + months, day = now.day + days, hour = 12 })) :: string
	end
	return { { label = "Next week", at = after(7, 0) }, { label = "Next month", at = after(0, 1) }, { label = "In three months", at = after(0, 3) }, { label = "No day" } }
end

--- What was just chosen, as long as it can be taken back; `full` only while the sign with it still stands.
local function chosen(vs, h, full: boolean?): any?
	local m = vs.made
	if m and words.now() >= m.till then
		vs.made = nil
		return nil
	end
	return if m and (not full or words.now() < m.at + h.sign_ms) then m else nil
end

--- What they can say to it with one tap. What stands in its field goes along with it, and the words on the buttons say so.
local function choices(vs, h, idea, small: boolean?): any
	local busy = vs.busy.yes or vs.busy.no or vs.busy.later or vs.busy.more or vs.busy.back
	if idea.stage == "later" or idea.stage == "no" then
		return ui.node("row", { key = "choose", gap = "sm" }, words.nodes(
			ui.button("Take it up again", { icon = "repeat", busy = busy, actions = { click = h.tap("back", idea.id) } }),
			if (idea.undo or 0) > 0 and not chosen(vs, h, true) then ui.button("Undo", { key = "undo", icon = "undo", variant = "quiet", actions = { click = h.tap("take_back", idea.id) } }) else nil
		))
	elseif idea.stage ~= "new" and idea.stage ~= "talking" then
		return nil
	end
	local typed = small and h.typed(`idea-{idea.id}`) ~= ""
	local size = if small then "sm" else nil
	local times
	if vs.times == idea.id then
		times = {}
		for i, time in dates() do
			times[i] = ui.button(time.label, { size = "sm", actions = { click = h.tap("later", `{idea.id}|{time.at or ""}`) } })
		end
	end
	return ui.node("col", { key = "choose", gap = "sm" }, words.nodes(
		ui.node("row", { key = "taps", role = if small then "huskyline.quick" else "huskyline.taps", gap = "sm", wrap = true }, words.nodes(
			ui.button(if typed then "Go, and …" else ACTS.yes, { size = size, title = if typed then ALONG else nil, variant = "primary", icon = "check", busy = vs.busy.yes, disabled = busy, actions = { click = h.tap("yes", idea.id) } }),
			if typed then nil else ui.button(ACTS.more, { size = size, busy = vs.busy.more, disabled = busy or idea.waits, actions = { click = h.tap("more", idea.id) } }),
			ui.button(if typed then "Later, and …" else ACTS.later, { key = "later", size = size, title = if typed then ALONG else nil, on = vs.times == idea.id, disabled = busy, actions = { click = `times={idea.id}` } }),
			ui.button(if typed then "No, and …" else ACTS.no, { size = size, title = if typed then ALONG else nil, variant = "quiet", busy = vs.busy.no, disabled = busy, actions = { click = h.tap("no", idea.id) } })
		)),
		if times then ui.node("row", { key = "times", gap = "xs", wrap = true }, times) else nil
	))
end

--- The one in front.
local function front(vs, h, idea): any
	local marks = badges(idea)
	local text = words.nodes(
		words.muted(whose(idea)),
		ui.node("text", { key = "title", role = "huskyline.big", spans = { ui.span(idea.title, "title") } }),
		if #marks > 0 then ui.node("row", { key = "marks", gap = "xs", wrap = true }, marks) else nil
	)
	local drawing = figure(vs, h, idea)
	return ui.node("card", { key = "card", role = "huskyline.idea", min = { w = 1 } }, { ui.node("col", { key = "in", gap = "md" }, words.nodes(
		ui.node("col", { key = "head", gap = "xs", actions = { click = h.tap("open", idea.id) } }, text),
		if drawing then ui.node("col", { key = "look", role = "huskyline.look" }, { drawing }) else nil,
		ui.node("col", { key = "brief", gap = "md", actions = { click = h.tap("open", idea.id) } }, words.nodes(
			ui.node("text", { key = "text", spans = { ui.span(if idea.brief ~= "" then idea.brief else idea.words or "") }, lines = 5 }),
			if idea.stand then ui.text({ ui.span("The lead: ", "muted"), ui.span(idea.stand, if idea.stand == "Against" then "warning" else "strong") }) else nil,
			way(idea, false)
		)),
		-- On a phone they stand at the thumb instead: see `dock`.
		if h.wide then choices(vs, h, idea) else nil,
		ui.node("row", { key = "deeper" }, { ui.button("Open it, and say something", { key = "open", size = "sm", variant = "quiet", icon = "arrow-right", actions = { click = h.tap("open", idea.id) } }) })
	)) })
end

--- One lies in front, and what comes next looks out behind it. A swipe or a tap brings it up.
local function deck(vs, h): any?
	local list = deck_of(vs)
	if #list == 0 then
		return nil
	end
	local i = at_of(vs, list)
	local idea = list[i]
	vs.at = idea.id
	local more = #list > 1
	local after = list[i % #list + 1]
	return ui.node("col", { key = "deck", role = "huskyline.deck", gap = "none", max = { w = "72ch" } }, words.nodes(
		if more then ui.node("card", { key = "behind", role = "huskyline.behind", min = { w = 1 }, title = "Show the next one", actions = { click = "next" } }, { ui.node("row", { key = "in", gap = "sm", align = "center" }, {
			ui.node("text", { key = "name", spans = { ui.span("Next: ", "muted"), ui.span(after.title) }, lines = 1, grow = 1, basis = 0 }),
			ui.node("icon", { name = "arrow-right", tone = "muted" }),
		}) }) else nil,
		ui.node("col", { key = `front-{idea.id}`, role = if vs.way == "before" then "huskyline.front.back" else "huskyline.front", actions = if more then { swipe = { left = "next", right = "before" } } else nil }, { front(vs, h, idea) })
	))
end

--- One on the wall: its drawing small, what it is, whose turn it is, and what takes no decision. All of it opens the idea.
local function tile(vs, h, idea): any
	local names = if #idea.projects == 0 then "No project yet" elseif idea.projects[1] == ALL then "All projects" else table.concat(idea.projects, ", ")
	local brief = if idea.brief ~= "" then idea.brief else idea.words or ""
	local told = vs.told and vs.told.id == idea.id and words.now() < vs.told.till and (vs.told.yours or not idea.yours) and vs.told.text
	local turn = told or idea.turn
	local yours = not told and idea.yours
	local saying = vs.saying == idea.id
	local m = chosen(vs, h)
	local can_undo = m and m.id == idea.id and not chosen(vs, h, true)
	local drawing = figure(vs, h, idea)
	return ui.node("card", { key = idea.id, role = "huskyline.tile", min = { w = 1 }, actions = { click = h.tap("open", idea.id) } }, { ui.node("col", { key = "all", role = "huskyline.tile.all", gap = "sm" }, words.nodes(
		ui.node("row", { key = "in", role = "huskyline.tile.in", gap = "md", align = "start", wrap = true }, words.nodes(
			if drawing then ui.node("col", { key = "thumb", role = "huskyline.thumb", max = { w = "14ch" } }, { drawing }) else nil,
			-- With large text the words go below the drawing.
			ui.node("col", { key = "text", gap = "xs", grow = 1, basis = 0, min = { w = "17ch" } }, words.nodes(
				ui.node("text", { key = "title", spans = { ui.span(idea.title, "strong") }, lines = 2 }),
				if brief ~= "" and brief ~= idea.title then ui.node("text", { key = "brief", spans = { ui.span(brief) }, lines = if turn and drawing then 1 else 2 }) else nil,
				if turn then ui.node("row", { key = "turn", gap = "xs", align = "center" }, {
					ui.node("icon", { name = if told then "check" elseif idea.going then "play" elseif yours then "message" else "clock", tone = if told then "success" elseif yours or idea.going then "accent" else "muted" }),
					ui.node("text", { key = "says", spans = { ui.span(turn, if yours or idea.going then "accent strong" elseif told then "success" else "muted") }, lines = 2, grow = 1, basis = 0 }),
				}) else nil,
				ui.node("text", { key = "where", spans = { ui.span(if turn then names else `{names} · {idea.label}`, "muted") }, lines = 1 })
			))
		)),
		ui.node("row", { key = "do", role = "huskyline.light", gap = "xs", align = "center" }, words.nodes(
			ui.button(if idea.loved then "♥ Liked" else "♡ Like", { key = "love", size = "sm", variant = "quiet", aria = "I like this. It decides nothing", title = "It decides nothing. The lead hears what you like", on = idea.loved == true, actions = { click = h.tap("love", idea.id) } }),
			h.raising("saying", idea.id, nil, "Say something", { size = "sm", variant = "quiet", icon = "message", on = saying }),
			if can_undo then ui.button("Undo", { key = "undo", size = "sm", variant = "quiet", icon = "undo", busy = vs.busy.undo, actions = { click = h.tap("take_back", idea.id) } }) else nil,
			ui.button("More", { key = "more", size = "sm", variant = "quiet", title = "Decide, copy, change the project", actions = { click = `more={idea.id}` } })
		)),
		if saying then h.write(`idea-{idea.id}`, { key = "write", verb = "say", arg = idea.id, placeholder = "What do you think?" }) else nil
	)) })
end

--- What they are looking for.
local function wanted(h): { string }?
	local list = {}
	for word in string.gmatch(string.lower(h.typed("find-idea")), "%S+") do
		table.insert(list, word)
	end
	return if #list > 0 then list else nil
end

local function has(idea, list: { string }): boolean
	local text = string.lower(table.concat({ idea.title, idea.brief, idea.words or "", table.concat(idea.projects, " ") }, " "))
	for _, word in list do
		if not string.find(text, word, 1, true) then
			return false
		end
	end
	return true
end

--- All that fit the choice on top, in their order: something new said there, what they like, the new ones, then by how far each is.
local function wall_of(vs, find: { string }?): { any }
	local held = if vs.hold and tern.now() - vs.hold.at < HOLD_MS then vs.hold.of else nil
	local list, order = {}, {}
	for i, idea in vs.data.ideas do
		if mine(vs, idea) and (vs.place == "" or PLACE[idea.stage] == vs.place) and (not find or has(idea, find)) then
			table.insert(list, idea)
			local rank = if idea.stage == "later" or idea.stage == "no" then RANK[idea.stage] elseif idea.id == vs.fresh then -1 elseif idea.unread > 0 then 0 elseif idea.loved then 1 else RANK[idea.stage]
			order[idea.id] = if held then (held[idea.id] or 0) + i / 10_000 else rank * 10_000 + i
		end
	end
	table.sort(list, function(a, b)
		return order[a.id] < order[b.id]
	end)
	return list
end

--- What they do to one must not move the others under their finger.
local function hold(vs)
	local of = {}
	for i, idea in wall_of(vs) do
		of[idea.id] = i
	end
	vs.hold = { at = tern.now(), of = of }
end

--- A small sign at the idea itself that it arrived.
local function tell(vs, h, id: string, text: string)
	local idea = find(vs, id)
	-- An answer that comes meanwhile says more.
	vs.told = { id = id, text = text, yours = idea ~= nil and idea.yours, till = words.now() + TOLD_MS }
	h.for_a_while(TOLD_MS)
end

local function wall(vs, h, key: string, list: { any }): any
	local tiles = {}
	for i, idea in list do
		tiles[i] = tile(vs, h, idea)
	end
	return ui.node("col", { key = key, role = "huskyline.wall", gap = "sm" }, tiles)
end

local function chips(vs, key: string, act: string, on: (string) -> boolean, first: any?): any
	local list = { first }
	for i, name in vs.data.projects do
		table.insert(list, ui.button(name, { key = `p{i}`, size = "sm", on = on(name), actions = { click = `{act}={name}` } }))
	end
	return ui.node("row", { key = key, role = "huskyline.chips", gap = "xs", wrap = true }, list)
end

--- One line is enough: the lead makes a document of it.
local function drop(vs, h): { any }
	return {
		chips(vs, "where", "where", function(name)
			return table.find(vs.where, name) ~= nil
		end, ui.button("The lead decides", { key = "none", size = "sm", on = #vs.where == 0, actions = { click = "where=" } })),
		h.write("idea-new", { key = "new", verb = "add", placeholder = "What if …", aria = "A new idea", title = "Drop it in", about = { label = "A new idea. Which project?", act = "adding=" } }),
	}
end

local function adding(vs, h): boolean
	return not vs.open and not vs.through and (vs.adding == true or #vs.data.ideas == 0)
end

local function nothing(h): any
	local begin = {}
	for i, text in BEGIN do
		begin[i] = ui.button(`{words.trim(text)} …`, { key = `b{i}`, size = "sm", actions = { click = `begin={i}` } })
	end
	return ui.node("empty", { key = "none", icon = "sparkle", title = "What should there be one day?", text = "Half a sentence is enough. The lead looks at what exists, draws it, and tells you honestly what it thinks." }, {
		ui.node("row", { key = "begin", gap = "xs", wrap = true, justify = "center" }, begin),
	})
end

local function learned(vs, h): any
	return h.fold("ideas-learned", "What your decisions say", { ui.node("col", { key = "in", gap = "sm" }, {
		ui.node("md", { text = vs.data.learned.text }),
		words.muted(`The lead reads this before it brings an idea. Written {words.when(vs.data.learned.at)}.`),
		h.write("ideas-correct", { key = "right", verb = "correct", placeholder = "Not right? Say it here", title = "Correct it" }),
	}) })
end

--- What of them is shown: by project, by how far they are, or one after another for whoever feels like it. Each choice closes it.
local function show(vs, h): any
	local there, places = {}, { [""] = true }
	for _, idea in vs.data.ideas do
		places[PLACE[idea.stage] or ""] = true
		for _, name in idea.projects do
			there[name] = true
		end
	end
	local names, far = { ui.button("All projects", { key = "all", size = "sm", on = vs.project == "", actions = { click = "project=" } }) }, {}
	for i, name in vs.data.projects do
		if there[name] or vs.project == name then
			table.insert(names, ui.button(name, { key = `n{i}`, size = "sm", on = vs.project == name, actions = { click = `project={name}` } }))
		end
	end
	for i, one in PLACES do
		if places[one[1]] or vs.place == one[1] then
			table.insert(far, ui.button(one[2], { key = `p{i}`, size = "sm", on = vs.place == one[1], actions = { click = `place={one[1]}` } }))
		end
	end
	return h.pop("show", "Show", words.nodes(
		ui.node("row", { key = "far", role = "huskyline.chips", gap = "xs", wrap = true }, far),
		if #names > 2 then ui.node("row", { key = "names", role = "huskyline.chips", gap = "xs", wrap = true }, names) else nil,
		if #deck_of(vs) > 1 then ui.node("row", { key = "do", role = "huskyline.chips" }, { ui.button("Swipe through them", { key = "through", size = "sm", variant = "quiet", icon = "layers", actions = { click = "through=on" } }) }) else nil
	))
end

--- One line on top. It scrolls away with the page and is there again as soon as they scroll up.
local function top(vs, h): any
	local finding = vs.finding or h.typed("find-idea") ~= ""
	local label = if vs.project ~= "" then vs.project else "All"
	for _, one in PLACES do
		if one[1] ~= "" and one[1] == vs.place then
			label = if vs.project ~= "" then `{vs.project} · {one[2]}` else one[2]
		end
	end
	return ui.node("row", { key = "top", role = if vs.back or finding then "huskyline.stay" else "huskyline.top", gap = "sm", align = "center", justify = "between" }, if finding then {
		ui.node("col", { key = "field", grow = 1, basis = 0 }, { h.field("find-idea", { one = true, icon = "search", placeholder = "Find an idea" }) }),
		ui.button("", { key = "none", icon = "x", variant = "quiet", title = "Show all again", aria = "Show all again", actions = { click = "finding=" } }),
	} else {
		ui.button(`{label} ▾`, { key = "show", aria = `Shown: {label}. Choose others`, on = vs.project ~= "" or vs.place ~= "", actions = { click = "more=show" } }),
	})
end

--- The page came to rest. Up a little brings the line on top back.
function ideas.scrolled(vs, at: number, whole)
	if vs.open then
		local left = whole.content.h - whole.view.h - at
		vs.far = left > 1.5 * whole.view.h
		if left < 60 and vs.one and vs.one.id == vs.open and vs.one.talk[1] then
			vs.read_to = vs.one.talk[#vs.one.talk].at
		end
		return
	end
	local was = vs.scroll or 0
	if not vs.open and not vs.through and math.abs(at - was) > 4 then
		vs.scroll, vs.back = at, at < was and at > 60
	end
end

local function overview(vs, h): { any }
	local nodes = { h.head("Ideas") }
	if #vs.data.ideas == 0 then
		table.insert(nodes, nothing(h))
		return nodes
	end
	nodes = words.nodes(about.sentence("ideas"), top(vs, h))
	local find = wanted(h)
	local shown, over = {}, { later = {}, no = {} }
	for _, idea in wall_of(vs, find) do
		-- Whoever looks for something, or for just these, sees them at once.
		table.insert(if over[idea.stage] and not find and vs.place == "" then over[idea.stage] else shown, idea)
	end
	if #shown > 0 then
		table.insert(nodes, wall(vs, h, "wall", shown))
	elseif find then
		table.insert(nodes, words.muted("No idea says that."))
	elseif #over.later + #over.no == 0 then
		table.insert(nodes, words.muted("Nothing stands here."))
	end
	for _, group in FOLDED do
		local list = over[group[1]]
		if #list > 0 then
			table.insert(nodes, h.fold(`ideas-{group[1]}`, `{group[2]} · {#list}`, { wall(vs, h, "list", list) }))
		end
	end
	if vs.data.learned and not find then
		table.insert(nodes, learned(vs, h))
	end
	return nodes
end

--- One by one, for whoever feels like it.
local function through(vs, h): { any }
	return {
		ui.node("row", { key = "back-row", role = "huskyline.stay" }, { ui.button("All ideas", { key = "back", icon = "arrow-left", variant = "quiet", actions = { click = "through=" } }) }),
		deck(vs, h) or words.muted("That was the last one."),
	}
end

--- A picture or film of it. A tap makes a picture large; with the pen it opens to be drawn on.
local function shown(vs, h, one, file): any
	local still = file.still and pictures.show(vs.kept, h, file.still)
	local pen = vs.pen == file.id
	if still then
		still.p.alt = file.label
		if pen then
			still.p.actions = { click = "annotate" }
		elseif file.kind ~= "picture" then
			still.p.actions = { click = h.tap("film", file.id) }
		end
	end
	local drawn = vs.drawn and vs.drawn.file == file.id
	return ui.node("col", { key = `pic-{file.id}`, gap = "xs" }, words.nodes(
		still,
		words.muted(words.dots({ file.label, if file.by == "owner" then "yours" else nil }, 2)),
		if pen and not drawn then words.plain("Tap the picture and draw on it.", "accent") else nil,
		ui.node("row", { key = "do", gap = "xs", wrap = true }, words.nodes(
			if file.kind ~= "picture" then ui.button(if file.kind == "film" then "Play" else "Open", { size = "sm", icon = "open", busy = vs.busy.open, actions = { click = h.tap("film", file.id) } }) else nil,
			if drawn then ui.button("Send the drawing", { size = "sm", variant = "primary", busy = vs.busy.draw, actions = { click = h.tap("draw", one.id) } }) else nil,
			if file.kind == "picture" and not drawn then ui.button("Draw on it", { key = "pen", size = "sm", variant = "quiet", icon = "edit", on = pen, actions = { click = `pen={file.id}` } }) else nil,
			ui.button("Comment", { key = "about", size = "sm", variant = "quiet", icon = "message", actions = { click = `about=file:{file.id}` } })
		))
	))
end

local function section(vs, h, one, key: string, title: string, nodes: { any }): any
	local comments = 0
	for _, t in one.talk do
		comments += if t.about and t.about.section == key then 1 else 0
	end
	table.insert(nodes, ui.node("row", { key = "do", gap = "xs", wrap = true }, {
		ui.button(if comments > 0 then `Comment · {comments}` else "Comment", { key = "about", size = "sm", variant = "quiet", icon = "message", actions = { click = `about=section:{key}` } }),
		h.raising("spark", `{one.id}-s-{key}`, nil, "Another idea", { size = "sm", variant = "quiet", icon = "sparkle", title = SPARK }),
	}))
	return h.fold(`idea-{one.id}-{key}`, title, { ui.node("col", { key = "in", gap = "md" }, nodes) })
end

--- What the lead thinks, also when it is not what they hope for. When the two differ, both stand side by side.
local function stands(vs, h, one): any
	local p = one.position
	if not p then
		return nil
	end
	local lead = ui.node("col", { key = "lead", gap = "xs", grow = 1, basis = 0, min = { w = "17ch" } }, {
		ui.text({ ui.span(if one.apart then "The lead" else "Where the lead stands", "muted strong") }),
		words.plain(p.says, if p.stand == "against" then "strong warning" else "strong"),
		words.plain(p.why),
	})
	local both = { lead }
	if one.apart then
		table.insert(both, ui.node("col", { key = "you", gap = "xs", grow = 1, basis = 0, min = { w = "17ch" } }, words.nodes(
			ui.text({ ui.span("You", "muted strong") }),
			words.plain(one.his.says, "strong"),
			if one.his.words then words.plain(one.his.words) else nil
		)))
	end
	local nodes = { ui.node("row", { key = "both", gap = "lg", wrap = true, align = "start" }, both) }
	if one.settled then
		table.insert(nodes, words.muted(`Settled by a {one.settled.by}: {one.settled.text}`))
	end
	table.insert(nodes, h.fold(`idea-{one.id}-doubt`, "What speaks against it", { ui.node("col", { key = "in", gap = "sm" }, {
		words.plain(p.against),
		ui.text({ ui.span("What would change the lead's mind: ", "muted"), ui.span(p.change) }),
	}) }))
	for i, o in one.objections do
		table.insert(nodes, words.muted(if o.turnedOut then `How your choice of {words.when(o.at)} turned out: {o.turnedOut.text}` else `The lead's objection is kept. {words.when(o.look)} it looks at how it turned out.`))
	end
	table.insert(nodes, ui.node("row", { key = "do" }, { ui.button("I see it differently", { key = "about", size = "sm", variant = "quiet", icon = "message", actions = { click = "about=section:position" } }) }))
	return ui.node("card", { key = "stands", tone = if one.apart and not one.settled then "warning" else nil }, { ui.node("col", { key = "in", gap = "sm" }, nodes) })
end

--- The ideas around it. A tap goes there.
local function map(h, one): any
	if #one.links == 0 and #one.joined == 0 and not one.into then
		return nil
	end
	local function node(key: string, id: string, says: string, title: string, about: string?)
		return ui.node("row", { key = key, role = "huskyline.tie", gap = "sm", align = "start", actions = { click = h.tap("open", id) } }, {
			ui.node("col", { key = "text", gap = "none", grow = 1, basis = 0 }, words.nodes(words.muted(says), words.plain(title, "strong"), if about then words.muted(about) else nil)),
			ui.node("icon", { name = "arrow-right", tone = "muted" }),
		})
	end
	local above, below = {}, {}
	if one.into then
		table.insert(above, node("into", one.into.id, "Goes on in", one.into.title))
	end
	for i, l in one.links do
		local up = (l.kind == "grew" or l.kind == "part") and not l.from
		table.insert(if up then above else below, node(`l{i}`, l.id, `{l.says} · {l.stage}`, l.title, l.why))
	end
	for i, other in one.joined do
		table.insert(below, node(`j{i}`, other.id, "Joined into this", other.title))
	end
	local nodes = { ui.rule("Ideas around it") }
	table.move(above, 1, #above, #nodes + 1, nodes)
	table.insert(nodes, ui.node("row", { key = "here", role = "huskyline.here" }, { words.plain(one.title, "accent strong") }))
	table.move(below, 1, #below, #nodes + 1, nodes)
	return ui.node("col", { key = "map", role = "huskyline.map", gap = "none" }, nodes)
end

local function talk(vs, h, one): any
	local nodes = { ui.rule("The talk") }
	if #one.talk == 0 then
		table.insert(nodes, words.muted("Nothing was said yet. Write below, or tap Comment at any part."))
	end
	local since = vs.since[one.id] or one.seenAt
	local before
	for _, t in one.talk do
		local you = t.by == "owner"
		local new = not you and t.at > since
		table.insert(nodes, ui.node("message", {
			key = t.id, side = if you then "end" else "start", author = if you then "You" else "Lead", time = words.when(t.at), continued = before == t.by, status = if new then "New" else nil,
		}, {
			-- A tap on what was said offers to make an idea of it.
			ui.node("col", { key = "said", role = "huskyline.said", gap = "xs", actions = { click = `message={t.id}` } }, words.nodes(if t.about then words.muted(`About: {t.about.label}`) else nil, if you then words.plain(t.text) else h.said(t.text))),
		}))
		if one.asked == t.id and vs.notyet ~= t.id then
			table.insert(nodes, ui.node("row", { key = `ask-{t.id}`, gap = "sm", wrap = true }, {
				ui.button("Go", { key = "yes", variant = "primary", icon = "check", busy = vs.busy.yes, actions = { click = h.tap("asked", `{one.id}|{t.id}`) } }),
				ui.button("Not yet", { key = "no", variant = "quiet", actions = { click = `notyet={t.id}` } }),
			}))
		end
		local spark = vs.spark and vs.spark.id == one.id and vs.spark
		if spark then
			local along = not spark.talk and not spark.about or spark.talk ~= nil and spark.talk[t.id] == true
			table.insert(nodes, ui.node("row", { key = `along-{t.id}`, justify = if you then "end" else "start" }, { ui.button(if along then "✓ Goes along" else "Take along", { key = "take", size = "sm", variant = "quiet", on = along, actions = { click = `along={t.id}` } }) }))
		elseif vs.message == t.id then
			table.insert(nodes, ui.node("row", { key = `spark-{t.id}`, justify = if you then "end" else "start" }, { h.raising("spark", `{one.id}-m-{t.id}`, nil, SPARK, { size = "sm", icon = "sparkle" }) }))
		end
		if t.spark and t.spark.became then
			table.insert(nodes, ui.node("row", { key = `became-{t.id}` }, { ui.button(`It became “{t.spark.title}”`, { key = "open", size = "sm", variant = "quiet", icon = "arrow-right", actions = { click = h.tap("open", t.spark.became) } }) }))
		elseif t.spark and vs.notyet ~= t.id then
			table.insert(nodes, ui.node("row", { key = `split-{t.id}`, gap = "sm", wrap = true }, {
				ui.button(`Split off “{t.spark.title}”`, { key = "yes", icon = "sparkle", busy = vs.busy.spark, actions = { click = h.tap("split", `{one.id}|{t.id}`) } }),
				ui.button("Not now", { key = "no", variant = "quiet", actions = { click = `notyet={t.id}` } }),
			}))
		end
		before = t.by
	end
	table.insert(nodes, h.posted(`idea-{one.id}`, function(text)
		local last = one.talk[#one.talk]
		return last ~= nil and (last.text == text or (one.talk[#one.talk - 1] or last).text == text)
	end))
	if one.waits then
		table.insert(nodes, ui.node("shimmer", { key = "waits", text = "The lead is on it…" }))
	end
	return ui.node("col", { key = "talk", gap = "sm" }, nodes)
end

local function changed(vs, one, wide: boolean): any
	local since = vs.since[one.id] or one.seenAt
	local new = {}
	for _, c in one.changes do
		if c.at > since and c.by ~= "owner" then
			table.insert(new, c.text or c.what)
		end
	end
	local answers = 0
	for _, t in one.talk do
		answers += if t.by == "lead" and t.at > since then 1 else 0
	end
	if (#new == 0 and answers == 0) or since == 0 then
		return nil
	end
	return ui.node("row", { key = "changed", role = "huskyline.changed", gap = "sm", align = "start", wrap = true }, words.nodes(
		ui.node("icon", { name = "sparkle", tone = "accent" }),
		ui.node("col", { key = "text", grow = 1, basis = 0, min = { w = "20ch" } }, { if #new > 0 then ui.text({ ui.span("Since you last looked: ", "muted"), ui.span(table.concat(new, " ")) }) else words.muted("The lead has answered.") }),
		if answers > 0 and not wide then ui.button("Read the answer", { key = "answer", size = "sm", actions = { click = "talk" } }) else nil
	))
end

local function list_of(items: { any }, make): { any }
	local nodes = {}
	for i, item in items do
		nodes[i] = make(item, i)
	end
	return nodes
end

--- After a Go: since when, what they see first and when, what came of each step, and the way to stop it.
local function under_way(vs, h, one): any
	local going = one.going
	local steps = {}
	for i, step in going.steps do
		steps[i] = ui.node("row", { key = `s{i}`, gap = "sm", align = "start" }, {
			ui.node("icon", { name = if step.done then "check" else "clock", tone = if step.done then "success" else "muted" }),
			ui.node("col", { key = "text", grow = 1, basis = 0 }, words.nodes(words.plain(step.text), if step.state and step.state ~= "" then words.muted(step.state) else nil)),
		})
	end
	return ui.node("col", { key = "going", role = "huskyline.changed", gap = "sm" }, words.nodes(
		ui.node("row", { key = "since", gap = "sm", align = "start" }, words.nodes(
			ui.node("col", { key = "text", gap = "xs", grow = 1, basis = 0 }, {
				ui.node("text", { key = "at", spans = { ui.span(`Going since {going.since}`, "accent strong") } }),
				if going.first then words.plain(going.first, "strong") else words.muted(if going.late then "The lead has not said yet what you see first. It was asked again." else "The lead says within minutes what you see first, and when."),
			}),
			-- Right after the tap Undo stands at the bottom, see `made`.
			if one.undo > 0 then (if chosen(vs, h, true) then nil else ui.button("Undo", { size = "sm", icon = "undo", actions = { click = h.tap("take_back", one.id) } }))
				else ui.button("Stop", { key = "stop", size = "sm", busy = vs.busy.stop, actions = { click = h.tap("stop", one.id) } })
		)),
		if #steps > 0 then ui.node("col", { key = "steps", gap = "xs" }, steps) else nil,
		words.muted(`Your Go covers: {one.covers}`)
	))
end

local function document(vs, h, one): { any }
	local old = one.version ~= nil
	local label = if #one.projects == 0 then "Which project?" elseif one.projects[1] == ALL then "All projects" else table.concat(one.projects, ", ")
	local nodes = {}
	local function add(node: any?)
		if node then
			table.insert(nodes, node)
		end
	end
	if old then
		add(ui.node("row", { key = "old", gap = "sm", align = "center", wrap = true }, { words.plain(`As it was {words.when(one.version.at)}`, "warning"), ui.button("Back to now", { key = "now", size = "sm", actions = { click = "version=" } }) }))
	end
	add(ui.node("text", { key = "title", role = "huskyline.big", spans = { ui.span(one.title, "title") } }))
	add(ui.node("row", { key = "whose", gap = "sm", align = "center", wrap = true }, {
		ui.button(label, { key = "project", size = "sm", on = vs.choosing == true, disabled = #one.requests > 0, actions = { click = "choosing" } }),
		words.muted(words.dots({ if one.by == "owner" then "your idea" else "from the lead", if one.size then `{one.size} piece of work` else nil }, 2)),
		ui.button(if one.loved then "♥ Liked" else "♡ Like", { key = "love", size = "sm", variant = "quiet", on = one.loved == true, busy = vs.busy.love, actions = { click = h.tap("love", one.id) } }),
		table.unpack(badges(one)),
	}))
	if vs.choosing then
		add(chips(vs, "projects", "of", function(name)
			return table.find(one.projects, name) ~= nil
		end, ui.button("All projects", { key = "all", size = "sm", on = one.projects[1] == ALL, actions = { click = `of={ALL}` } })))
	end
	add(changed(vs, one, h.wide))
	add(way(one, true))
	if one.going and not old then
		add(under_way(vs, h, one))
	elseif one.covers and not old then
		add(words.muted(`Your Go covered: {one.covers}`))
	end
	if one.line ~= "" and #one.requests == 0 then
		add(words.muted(one.line))
	end
	for i, r in one.requests do
		add(ui.node("card", { key = `r{i}`, min = { w = 1 }, actions = { click = `request={r.id}` } }, { ui.node("row", { key = "in", gap = "sm", align = "center" }, {
			ui.node("col", { key = "text", gap = "xs", grow = 1, basis = 0 }, words.nodes(ui.text({ ui.span(`{r.project}: `, "muted"), ui.span(r.label, "strong"), ui.span(if r.way and r.way.line ~= "" then ` · {r.way.line}` else "", "muted") }), if r.line ~= "" then words.muted(r.line) else nil)),
			ui.node("icon", { name = "arrow-right", tone = "muted" }),
		}) }))
	end
	if one.outcome then
		add(ui.node("card", { key = "outcome", tone = if one.outcome.kept == "yes" then "success" elseif one.outcome.kept == "no" then "warning" else nil }, { ui.node("col", { key = "in", gap = "xs" }, { words.plain(one.outcome.says, "strong"), words.plain(one.outcome.text) }) }))
	end
	if one.brief ~= "" then
		add(words.plain(one.brief))
	elseif one.words[1] then
		add(words.plain(`“{one.words[1].text}”`))
	end
	if one.cover then
		add(ui.node("md", { key = "cover", role = "huskyline.figure", text = one.cover }))
	end
	-- What else they can say stands at their thumb, above the field.
	if not old and (one.stage == "later" or one.stage == "no") then
		add(choices(vs, h, one))
	end
	add(stands(vs, h, one))
	if one.step then
		add(ui.node("col", { key = "step", gap = "xs" }, { ui.text({ ui.span("The first step", "muted strong") }), words.plain(one.step) }))
	end
	if one.promise then
		add(ui.node("col", { key = "promise", gap = "xs" }, { ui.text({ ui.span("What it should change", "muted strong") }), words.plain(one.promise) }))
	end
	for i, d in one.decided do
		add(ui.node("row", { key = `d{i}`, gap = "sm", align = "start" }, { ui.node("icon", { name = "check", tone = "success" }), ui.node("col", { key = "text", gap = "none", grow = 1, basis = 0 }, { words.plain(d.text), words.muted(`You, {words.when(d.at)}: “{d.words}”`) }) }))
	end
	local parts, loose, there = {}, {}, {}
	for _, s in one.sections do
		there[s.key] = true
	end
	for _, s in one.sections do
		local inside = { ui.node("md", { key = "text", role = "huskyline.figure", text = s.text }) }
		for _, file in if old then {} else one.files do
			if file.section == s.key then
				table.insert(inside, shown(vs, h, one, file))
			end
		end
		table.insert(parts, section(vs, h, one, s.key, s.title, inside))
	end
	for _, file in if old then {} else one.files do
		if not (file.section and there[file.section]) then
			table.insert(loose, shown(vs, h, one, file))
		end
	end
	if #loose > 0 then
		add(ui.node("col", { key = "pictures", gap = "md" }, loose))
	end
	if #one.evidence > 0 then
		table.insert(parts, h.fold(`idea-{one.id}-sources`, "Sources", list_of(one.evidence, function(e, i)
			return ui.node("row", { key = `e{i}`, gap = "sm", align = "start" }, words.nodes(ui.node("col", { key = "text", grow = 1, basis = 0 }, { words.plain(e.text) }), if e.link then ui.button("Open", { size = "sm", icon = "open", actions = { click = `link={i}` } }) else nil))
		end)))
	end
	if #parts > 0 then
		add(ui.node("col", { key = "parts", gap = "sm" }, parts))
	end
	for i, f in one.fits do
		add(ui.node("row", { key = `fit{i}`, gap = "sm", align = "center" }, { ui.node("col", { key = "text", grow = 1, basis = 0 }, { ui.text({ ui.span(`Would also work for {f.project}: `, "strong"), ui.span(f.why) }) }), ui.button(`Add {f.project}`, { key = "add", size = "sm", actions = { click = h.tap("fit", `{one.id}|{f.project}`) } }) }))
	end
	add(map(h, one))
	if #one.versions > 0 then
		local list = list_of(one.versions, function(v)
			return ui.button(words.when(v.at), { key = `v{v.n}`, size = "sm", on = old and one.version.n == v.n, actions = { click = `version={v.n}` } })
		end)
		add(h.fold(`idea-{one.id}-versions`, "How it was before", { ui.node("row", { key = "list", gap = "xs", wrap = true }, list) }))
	end
	return nodes
end

local function page(vs, h): { any }
	local back = ui.node("row", { key = "back-row", role = "huskyline.stay" }, { ui.button("Ideas", { key = "back", icon = "arrow-left", variant = "quiet", actions = { click = h.tap("close") } }) })
	local one = vs.one
	if not one or one.id ~= vs.open then
		return { back, ui.node("skeleton", { key = "wait", shape = "rows", rows = 5 }) }
	end
	local doc = document(vs, h, one)
	if h.wide then
		return { back, ui.node("row", { key = "two", gap = "lg", align = "start" }, {
			ui.node("col", { key = "doc", gap = "md", grow = 3, basis = 0, max = { w = "80ch" } }, doc),
			ui.node("col", { key = "beside", grow = 2, basis = 0, max = { w = "60ch" } }, { talk(vs, h, one) }),
		}) }
	end
	table.insert(doc, talk(vs, h, one))
	return { back, ui.node("col", { key = "doc", gap = "md", max = { w = "80ch" } }, doc) }
end

function ideas.view(vs, h): { any }
	return if vs.open then { ui.node("col", { key = "idea", gap = "md" }, page(vs, h)) } elseif vs.through then through(vs, h) else overview(vs, h)
end

--- What they can do with one from the wall, beside what stands on it: decide, pass it on, put it under another project.
function ideas.pop(vs, h): any
	if vs.more == "show" then
		return show(vs, h)
	end
	local idea = find(vs, vs.more)
	if not idea then
		return h.pop("more", "This idea is gone", {})
	end
	return h.pop("more", idea.title, words.nodes(
		choices(vs, h, idea),
		if #idea.requests == 0 then ui.node("col", { key = "which", gap = "xs" }, { words.muted("It belongs to"), chips(vs, "projects", "of", function(name)
			return table.find(idea.projects, name) ~= nil
		end, ui.button("All projects", { key = "all", size = "sm", on = idea.projects[1] == ALL, actions = { click = `of={ALL}` } })) }) else nil,
		ui.node("row", { key = "spark", role = "huskyline.chips" }, { h.raising("spark", `{idea.id}-t-all`, nil, SPARK, { size = "sm", variant = "quiet", icon = "sparkle" }) }),
		ui.node("row", { key = "do", role = "huskyline.chips" }, { ui.button("Copy the text, to send it to someone", { key = "copy", size = "sm", variant = "quiet", actions = { click = `copy={idea.id}` } }) })
	))
end

local SAID = { yes = "You said go:", later = "Put off:", no = "Put away:", back = "It is back:" }

--- What they have just chosen: what a Go covers, Undo as long as nobody was told, and why, for one tap nobody has to make.
local function made(vs, h): any?
	local m = chosen(vs, h, not vs.through)
	if not m then
		return nil
	end
	if not chosen(vs, h, true) then
		-- Where no card of it is in sight, the small one stands here.
		return ui.node("row", { key = "made", justify = "end" }, { ui.button("Undo", { size = "sm", icon = "undo", busy = vs.busy.undo, actions = { click = h.tap("take_back", m.id) } }) })
	end
	local list = {}
	for i, text in if m.why then {} else vs.data.reasons[m.to] or {} do
		list[i] = ui.button(text, { size = "sm", variant = "quiet", actions = { click = h.tap("reason", `{m.id}|{text}`) } })
	end
	return ui.node("col", { key = "made", role = "huskyline.changed", gap = "xs", actions = { swipe = { left = "made=", right = "made=" } } }, words.nodes(
		ui.node("row", { key = "what", gap = "sm", align = "start" }, {
			ui.node("col", { key = "text", gap = "xs", grow = 1, basis = 0 }, words.nodes(
				ui.node("text", { key = "title", spans = { ui.span(`{SAID[m.to]} {m.title}`, "strong") }, lines = 2 }),
				if m.covers then ui.node("text", { key = "covers", spans = { ui.span(m.covers, "muted") }, lines = 4 }) else nil
			)),
			ui.button("Undo", { size = "sm", icon = "undo", busy = vs.busy.undo, actions = { click = h.tap("take_back", m.id) } }),
			ui.button("", { key = "none", size = "sm", icon = "x", variant = "quiet", title = "Close", aria = "Close", actions = { click = "made=" } }),
		}),
		if #list > 0 then ui.node("row", { key = "why", gap = "xs", align = "center", wrap = true }, { words.muted("Why, if you like:"), table.unpack(list) }) else nil
	))
end

--- The field for an idea that came out of another one, and what of that one goes along.
local function sparking(vs, h): any
	local spark = vs.spark
	local n = 0
	for _ in spark.talk or {} do
		n += 1
	end
	local along = if spark.about then `“{spark.label}”` elseif not spark.talk then "the whole talk" elseif n == 1 then "one message" else `{n} messages`
	return h.write(`spark-{spark.id}`, { key = "spark", verb = "spark", arg = spark.id, placeholder = "What is the other idea?", about = { label = `A new idea. Goes along: {along}`, act = "spark=" } })
end

--- One question after it, about the one it came from. No answer is one as well.
local function and_this(vs, h): any
	local was = vs.sparked
	local idea = find(vs, was.id)
	local open_ = idea and (idea.stage == "new" or idea.stage == "talking")
	return ui.node("col", { key = "sparked", role = "huskyline.changed", gap = "xs" }, words.nodes(
		ui.node("row", { key = "what", gap = "sm", align = "center" }, {
			ui.node("text", { key = "title", spans = { ui.span(`“{was.title}” is an idea of its own now`, "strong") }, lines = 2, grow = 1, basis = 0 }),
			ui.button("Open it", { key = "open", size = "sm", actions = { click = h.tap("open", was.became) } }),
		}),
		ui.node("row", { key = "and", role = "huskyline.chips", gap = "xs", align = "center", wrap = true }, words.nodes(
			if open_ then words.muted("And this one?") else nil,
			ui.button(if open_ then "Keep" else "Close", { key = "keep", size = "sm", actions = { click = "keep" } }),
			if open_ then ui.button(ACTS.later, { key = "later", size = "sm", variant = "quiet", actions = { click = h.tap("later", `{was.id}|`) } }) else nil,
			if open_ then ui.button("No", { key = "no", size = "sm", variant = "quiet", actions = { click = h.tap("no", was.id) } }) else nil
		))
	))
end

--- Under an open idea, always there: what came and went would move the page under a finger. At its right end is the way to the top.
function ideas.foot(vs, h): any?
	local one = vs.open and vs.one
	if not one or one.id ~= vs.open or vs.spark then
		return nil
	end
	local last = one.talk[#one.talk]
	local newer = vs.far and last and last.by == "lead" and last.at > (vs.read_to or vs.since[one.id] or one.seenAt)
	return ui.node("row", { key = "ways", role = "huskyline.ways", gap = "xs", align = "center", justify = "between" }, words.nodes(
		h.raising("spark", `{one.id}-t-all`, nil, if newer then "Another idea" else SPARK, { size = "sm", variant = "quiet", icon = "sparkle", title = SPARK }),
		if newer then ui.button("New below", { key = "newest", size = "sm", icon = "arrow-down", title = "To the newest", aria = "To the newest", actions = { click = "newest" } }) else nil
	))
end

function ideas.dock(vs, h): { any }
	if vs.spark then
		return { sparking(vs, h) }
	end
	local nodes = words.nodes(made(vs, h), if vs.sparked and words.now() < vs.sparked.till then and_this(vs, h) else nil)
	if adding(vs, h) then
		for _, node in drop(vs, h) do
			table.insert(nodes, node)
		end
	elseif not vs.open and not vs.through then
		-- With large text there is room for the plus alone.
		local round = h.tight
		table.insert(nodes, 1, h.raising("adding", "on", if round then "huskyline.new.round" else "huskyline.new", if round then "" else "New idea", { icon = "plus", title = "New idea", aria = "New idea" }))
	end
	local idea = if vs.open or h.wide or not vs.through then nil else find(vs, vs.at)
	if idea and idea.forYou and mine(vs, idea) then
		table.insert(nodes, choices(vs, h, idea))
	end
	local one = vs.open and vs.one
	if one and one.id == vs.open and not one.version then
		if one.stage == "new" or one.stage == "talking" then
			table.insert(nodes, choices(vs, h, one, true))
		end
		table.insert(nodes, h.write(`idea-{one.id}`, { key = "say", verb = "say", arg = one.id, placeholder = "Say what you think", talk = true, about = if vs.about then { label = `About: {vs.about.label}`, act = "about=" } else nil }))
	end
	return nodes
end

--- A choice, with Undo. What stands in the field of the open idea goes along as their words. The next one comes up by itself.
local function choose(vs, h, name: string, id: string, body: any)
	local field = `idea-{id}`
	local text = if vs.open == id and name ~= "more" and name ~= "back" then h.typed(field) else ""
	h.stop_typing()
	hold(vs)
	vs.sparked = nil
	body.id = id
	if text ~= "" then
		body.text, body.about = text, vs.about and vs.about.of
	end
	send(vs, h, name, body, function(result)
		vs.times, vs.way = nil, "next"
		h.close_pop()
		local idea = find(vs, id)
		if idea then
			idea.forYou = false
		end
		if text ~= "" then
			vs.about = nil
			if h.typed(field) == text then
				h.clear(field)
			end
		end
		if name == "more" then
			if vs.open then
				h.toast("success", "The lead writes more about it.")
			else
				tell(vs, h, id, "Got it. The lead writes more about it")
			end
			return
		end
		if name == "yes" and vs.open == id then
			-- What happens now stands on top.
			h.to_top()
		end
		vs.made = { id = id, to = name, title = idea and idea.title or "", covers = result.covers, at = words.now(), till = words.now() + (result.undo or 0), text = text, why = text ~= "" or body.asked ~= nil }
		h.for_a_while(h.sign_ms)
		h.for_a_while(result.undo or 0)
	end)
end

--- Taken back, what went along stands in the field again.
local function undo(vs, h, id: string)
	local was = vs.made
	send(vs, h, "undo", { id = id }, function()
		vs.made, vs.at = nil, id
		if was and was.id == id and was.text ~= "" and h.typed(`idea-{id}`) == "" then
			h.type(`idea-{id}`, was.text)
		end
	end)
end

function ideas.tap(vs, h, verb: string, arg: string)
	if verb == "open" then
		if not vs.open and not vs.through then
			hold(vs)
		end
		vs.saying = nil
		open(vs, h, arg)
		read(vs, h, arg, true)
	elseif verb == "close" then
		local id = vs.open
		vs.open, vs.version, vs.about, vs.choosing, vs.spark, vs.message = nil, nil, nil, nil, nil, nil
		h.stop_typing()
		if id then
			vs.since[id] = nil
			read(vs, h, id, false)
		end
	elseif verb == "add" then
		local where = vs.where
		h.post("idea-new", "/ideas/add", function(text)
			return { text = text, projects = tern.json.array(where) }
		end, function(made)
			vs.where, vs.adding = {}, nil
			h.stop_typing()
			if made.joined then
				h.toast("success", `It belongs to “{made.joined}”, so it went there.`)
			else
				vs.hold, vs.fresh, vs.place, vs.project = nil, made.id, "", ""
				tell(vs, h, made.id, "It is in. The lead looks at it now")
				h.to_top()
			end
			h.reload("ideas")
		end)
	elseif verb == "say" then
		local about = vs.about
		vs.about = nil
		h.post(`idea-{arg}`, "/ideas/say", function(text)
			return { id = arg, text = text, about = about and about.of }
		end, function()
			if vs.open then
				read(vs, h, arg, false)
			else
				vs.saying = nil
				h.stop_typing()
				tell(vs, h, arg, "Got it. The lead looks into it")
				h.reload("ideas")
			end
		end, about and about.label)
	elseif verb == "later" then
		local id, at = string.match(arg, "^([^|]+)|(.*)$")
		choose(vs, h, "later", id, { ["until"] = if at ~= "" then at else nil })
	elseif verb == "spark" and vs.spark then
		local spark = vs.spark
		local of = {}
		for id in spark.talk or {} do
			table.insert(of, id)
		end
		h.post(`spark-{arg}`, "/ideas/spark", function(text)
			return { id = arg, text = text, talk = if #of > 0 then of else nil, about = spark.about }
		end, function(made)
			h.stop_typing()
			vs.spark, vs.message = nil, nil
			vs.fresh, vs.sparked = made.id, { id = arg, became = made.id, title = made.title, till = words.now() + ASK_MS }
			h.for_a_while(ASK_MS)
			h.reload("ideas")
		end)
	elseif verb == "split" then
		local id, offer = string.match(arg, "^([^|]+)|(.*)$")
		send(vs, h, "spark", { id = id, offered = offer }, function(made)
			vs.fresh, vs.sparked = made.id, { id = id, became = made.id, title = made.title, till = words.now() + ASK_MS }
			h.for_a_while(ASK_MS)
		end)
	elseif verb == "stop" then
		h.confirm("Stop it?", "What is done stays, and nothing more is built. The idea stands with the others again.", "Stop", function()
			send(vs, h, "stop", { id = arg }, function()
				h.toast("success", "Stopped. The lead ends what still runs.")
			end)
		end)
	elseif verb == "asked" then
		local id, question = string.match(arg, "^([^|]+)|(.*)$")
		choose(vs, h, "yes", id, { asked = question })
	elseif verb == "take_back" then
		undo(vs, h, arg)
	elseif verb == "yes" or verb == "no" or verb == "more" or verb == "back" then
		choose(vs, h, verb, arg, {})
	elseif verb == "love" then
		local idea = find(vs, arg)
		if idea then
			local on = not idea.loved
			if not vs.open then
				hold(vs)
			end
			send(vs, h, "love", { id = arg, on = on }, function()
				idea.loved = on
				if vs.one and vs.one.id == arg then
					vs.one.loved = on
				end
				tell(vs, h, arg, if on then "The lead hears that you like it. Nothing starts" else "Taken back")
			end)
		end
	elseif verb == "reason" then
		local id, text = string.match(arg, "^([^|]+)|(.*)$")
		if vs.made then
			vs.made.why = true
		end
		send(vs, h, "reason", { id = id, text = text })
	elseif verb == "correct" then
		h.post("ideas-correct", "/ideas/correct", function(text)
			return { text = text }
		end, function()
			h.toast("success", "The lead writes it anew.")
			h.reload("ideas")
		end)
	elseif verb == "fit" and vs.one then
		local id, name = string.match(arg, "^([^|]+)|(.*)$")
		local all = table.clone(vs.one.projects)
		table.insert(all, name)
		send(vs, h, "projects", { id = id, projects = all })
	elseif verb == "film" then
		for _, file in vs.one and vs.one.files or {} do
			if file.id == arg then
				h.sheet({ id = `show:{arg}`, title = file.label or vs.one.title, files = { file }, look = "/ideas/look", open = "/ideas/open" })
			end
		end
	elseif verb == "draw" and vs.drawn then
		local drawn = vs.drawn
		send(vs, h, "draw", { id = arg, file = drawn.file, mime = drawn.mime, data = drawn.data }, function()
			vs.drawn, vs.pen = nil, nil
		end)
	end
end

--- A finished drawing. Any program could send one, so it only waits here for their tap.
function ideas.change(vs, _h, id: string, value: any)
	local file = string.match(id, "pic%-(show%-%x+)")
	if file and vs.pen == file and type(value) == "table" and type(value.data) == "string" then
		vs.drawn = { file = file, mime = value.mime, data = value.data }
	end
end

local function toggled(list: { string }, name: string): { string }
	if name == ALL then
		return if list[1] == ALL then {} else { ALL }
	end
	local out = {}
	for _, one in list do
		if one ~= name and one ~= ALL then
			table.insert(out, one)
		end
	end
	if not table.find(list, name) then
		table.insert(out, name)
	end
	return out
end

--- They went to another tab.
function ideas.leave(vs)
	vs.sparked = nil
	if vs.made then
		vs.made.at = 0
	end
end

function ideas.act(vs, h, act: string, value: string)
	if act == "next" or act == "before" then
		local list = deck_of(vs)
		if #list > 0 then
			vs.at = list[(at_of(vs, list) - 1 + (if act == "next" then 1 else -1)) % #list + 1].id
			vs.way, vs.times = act, nil
			h.moved("ideas")
		end
	elseif act == "through" then
		vs.through, vs.times, vs.way = value == "on", nil, "next"
		h.close_pop()
	elseif act == "place" or act == "project" then
		vs[act], vs.hold = value, nil
		h.close_pop()
		h.to_top()
	elseif act == "finding" then
		vs.finding = value == "on"
		if vs.finding then
			h.start_typing("find-idea", "top.field.field-find-idea")
		else
			h.clear("find-idea")
		end
	elseif act == "adding" then
		vs.adding = value == "on"
		if vs.adding then
			h.start_typing("idea-new", "dock.new.row.field-idea-new")
		else
			h.stop_typing()
		end
	elseif act == "saying" then
		vs.saying, vs.about = if vs.saying == value then nil else value, nil
		if vs.saying then
			hold(vs)
			h.start_typing(`idea-{value}`, `wall.{value}.all.write.row.field-idea-{value}`)
		else
			h.stop_typing()
		end
	elseif act == "made" and vs.made then
		-- Put away it is still small on the card.
		vs.made.at = 0
	elseif act == "message" then
		vs.message = if vs.message == value then nil else value
	elseif act == "keep" then
		vs.sparked = nil
	elseif act == "spark" then
		if value == "" then
			vs.spark = nil
			h.stop_typing()
			return
		end
		-- The idea, and what of it goes along: all of the talk, one message, or one part.
		local id, kind, which = string.match(value, "^(i%-%x+)%-(%a)%-(.+)$")
		if id then
			vs.spark, vs.sparked, vs.about, vs.saying, vs.message = { id = id }, nil, nil, nil, nil
			if kind == "m" then
				vs.spark.talk = { [which] = true }
			elseif kind == "s" then
				vs.spark.about, vs.spark.label = { section = which }, which
				for _, one in if vs.one then vs.one.sections else {} do
					if one.key == which then
						vs.spark.label = one.title
					end
				end
			end
			h.close_pop()
			h.start_typing(`spark-{id}`, `dock.spark.row.field-spark-{id}`)
		end
	elseif act == "along" and vs.spark and vs.one then
		local of = vs.spark.talk
		if not of then
			of = {}
			for _, t in if vs.spark.about then {} else vs.one.talk do
				of[t.id] = true
			end
		end
		of[value] = if of[value] then nil else true
		vs.spark.talk, vs.spark.about = of, nil
	elseif act == "newest" then
		h.to_newest()
	elseif act == "more" then
		vs.more, vs.times = value, nil
		h.show_pop("view")
	elseif act == "copy" then
		local idea = find(vs, value)
		if idea then
			h.copy(`{idea.title}\n\n{if idea.brief ~= "" then idea.brief else idea.words or ""}`)
			h.close_pop()
			tell(vs, h, value, "Copied. Paste it where you like")
		end
	elseif act == "where" then
		vs.where = if value == "" then {} else toggled(vs.where, value)
	elseif act == "begin" then
		vs.adding = true
		h.type("idea-new", BEGIN[tonumber(value) or 1])
	elseif act == "times" then
		vs.times = if vs.times == value then nil else value
	elseif act == "notyet" then
		vs.notyet = value
	elseif act == "choosing" then
		vs.choosing = not vs.choosing
	elseif act == "of" then
		-- Which project it stands under permits nothing.
		local idea = if vs.open then vs.one else find(vs, vs.more)
		if idea then
			send(vs, h, "projects", { id = idea.id, projects = tern.json.array(toggled(idea.projects, value)) })
		end
	elseif act == "about" and vs.one then
		local kind, id = string.match(value, "^(%a+):(.+)$")
		vs.about = nil
		if kind then
			local label = if id == "position" then "Where the lead stands" else id
			for _, one in if kind == "file" then vs.one.files else vs.one.sections do
				if (one.id or one.key) == id then
					label = one.label or one.title
				end
			end
			vs.about = { of = { [kind] = id }, label = label }
		end
	elseif act == "talk" and vs.one then
		h.reveal(`main.ideas-in-{vs.open}.idea.doc.talk`)
	elseif act == "pen" then
		vs.pen, vs.drawn = if vs.pen == value then nil else value, nil
	elseif act == "version" then
		vs.version = tonumber(value)
		load_one(vs, h, h.render)
	elseif act == "request" then
		h.go("requests", value)
	elseif act == "link" and vs.one then
		local e = vs.one.evidence[tonumber(value) or 0]
		if e and e.link then
			h.open(e.link)
		end
	end
end

--- From the search on top: only the ideas that say it stay on the wall.
function ideas.find(vs, h, text: string)
	vs.finding, vs.open, vs.through = true, nil, nil
	h.type("find-idea", text)
end

function ideas.known(vs, id: string)
	local one = find(vs, id)
	return one and { title = one.title, line = if one.turn and one.turn ~= "" then one.turn else one.label, new = one.answered or (one.unread or 0) > 0 }
end

function ideas.pick(vs, h, id: string)
	open(vs, h, id)
end

return ideas
