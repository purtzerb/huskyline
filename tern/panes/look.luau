-- What the lead and agents made for the owner to see. On Decide what asks them something, with their answers, what is held and what is only
-- to look at; at a request what belongs to it; and on a tap all of it over the page (sheet.luau). Where each stands says the server alone
-- (src/shows.mjs, src/asks.mjs). No answer here is a yes to an approval: those have a card of their own in needs.luau.

local ui = tern.ui
local needs = require("./needs")
local sheet = require("./sheet")
local talk = require("./talk")
local words = require("./words")

--- So many of those that are gone stand in one fold. The others are at their requests.
local BEFORE = 30
local look = {}

function look.new()
	return { shows = {}, mine = {}, busy = {}, turn = 0, undone = {}, tries = {}, kept = {} }
end

function look.load(vs, h, done)
	local turn = vs.turn
	h.as_owner("/owner/shows", {}, function(answer, problem)
		-- What was asked for before the server had a tap would undo that tap on the screen. After each tap it is read again.
		if type(answer) == "table" and type(answer.shows) == "table" and turn == vs.turn and not next(vs.busy) then
			table.clear(vs.mine)
			local new = {}
			for i, show in answer.shows do
				new[i] = `{show.id} {show.gone} {show.stand and table.concat(show.stand.open, ",")}`
			end
			local shape = table.concat(new, " ")
			if vs.shape and vs.shape ~= shape then
				h.moved("needs")
			end
			vs.shows, vs.shape = answer.shows, shape
		end
		vs.problem = problem
		done(problem)
	end)
end

local ICON = { picture = "image", film = "play", pdf = "file", page = "globe", sound = "play", model = "box", text = "file" }
local NAME = { picture = "Picture", pdf = "PDF", page = "A page to try", sound = "Sound", model = "A model to turn", text = "To read" }

local function what(show): string
	local first = show.files[1]
	if #show.files > 1 then
		return `{#show.files} to look through`
	elseif first.kind == "film" then
		return `Film, {if first.seconds >= 60 then `{math.floor(first.seconds / 60)} min {math.floor(first.seconds % 60)} s` else `{math.ceil(first.seconds)} s`}`
	end
	return NAME[first.kind] or "To see"
end

--- Why it stands under Look no more, or nil. What they tapped counts before the server has said it.
local function gone(vs, show): string?
	-- Opening one takes it off the page at the next visit, never under their finger.
	return vs.mine[show.id] or if show.gone == "opened" and vs.kept[show.id] then nil else show.gone
end

local WHY = { settled = "It needs no answer any more", answered = "You answered it", held = "You hold it", good = "You said it looks good", decided = "You decided about it", newer = "There is a newer one", away = "Put away" }

local answers

--- What they can say to one of them, the same on its card and at the foot of its sheet. `short` where the field stands right below and
--- the arrows need the room.
local function judge(vs, h, show, short: boolean?): any
	local why = gone(vs, show)
	if show.ask then
		-- A page to choose on is open here already, and a review has its lines on Decide.
		return if show.parts then ui.node("row", { key = "judge" }, { ui.button(`Answer the {#show.parts} parts`, { key = "review", icon = "list-checks", actions = { click = h.tap("show", `review:{show.id}`) } }) })
			elseif why and why ~= "held" then words.muted(`{WHY[why]}.`)
			else answers(vs, h, show, "", show.ask, true)
	end
	return ui.node("row", { key = "judge", role = "huskyline.judge", gap = "xs", align = "center", wrap = true }, words.nodes(
		if why == "good" then words.muted(`{WHY.good}.`) else ui.button("Looks good", { key = "good", icon = "check", disabled = vs.busy[show.id] == true, actions = { click = h.tap("show", `good:{show.id}`) } }),
		if short then nil else h.raising("lookchange", show.id, nil, "Change something", {}),
		if why then nil else ui.button("Put away", { key = "away", variant = "quiet", disabled = vs.busy[show.id] == true, actions = { click = h.tap("show", `away:{show.id}`) } })
	))
end

--- One of them small: its still picture and what it is. A tap on it opens it. `asks` puts below what they can say to it.
function look.small(vs, h, show, asks: boolean?): any
	local first = show.files[1]
	local still = if show.private then nil else sheet.picture(h.sheets(), h, first.still)
	-- Drawn unseen, so that it is on the phone before it is opened.
	local large = if still and not show.seenAt and first.large then sheet.picture(h.sheets(), h, first.large) else nil
	local new = not show.seenAt and not gone(vs, show)
	return ui.node("card", { key = `look-{show.id}`, min = { w = 1 } }, { ui.node("col", { key = "all", gap = "sm" }, words.nodes(
		ui.node("row", { key = "in", role = "huskyline.look.in", gap = "md", align = "center", actions = { click = h.tap("show", show.id) } }, words.nodes(
			ui.node("col", { key = "picture", max = { w = 0.35 } }, words.nodes(
				if still then ui.node("image", { key = "still", blob = still, alt = show.title, max = { h = "7lines" }, actions = { click = h.tap("show", show.id) } }) else ui.node("icon", { name = if show.private then "lock" else ICON[show.files[1].kind], tone = "muted" }),
				if large then ui.node("image", { key = "large", blob = large, hidden = true }) else nil
			)),
			ui.node("col", { key = "text", gap = "xs", grow = 1, basis = 0 }, {
				words.plain(show.title, "strong"),
				words.muted(words.dots({ if show.private then "Private" else nil, what(show), show.project, words.when(show.at) }, 4)),
			}),
			if new then ui.node("text", { key = "new", spans = { ui.span("●", "accent") }, title = "New", aria = "New" }) else nil,
			ui.node("icon", { key = "open", name = "arrow-right", tone = "muted" })
		)),
		if asks then judge(vs, h, show) else nil
	)) })
end

--- For the small card: what it is, and its still picture.
function look.known(vs, h, id: string): (any?, string?)
	for _, show in vs.shows do
		if show.id == id then
			return { title = show.title, line = words.dots({ what(show), show.project }, 2), new = not show.seenAt and not gone(vs, show) }, if show.private then nil else sheet.picture(h.sheets(), h, show.files[1].still)
		end
	end
	return nil
end

--- One that is gone, in a line. Its picture is not read for that.
local function before_line(vs, h, show): any
	return ui.node("row", { key = `before-{show.id}`, role = "huskyline.judge", gap = "sm", align = "center", actions = { click = h.tap("show", show.id) } }, {
		ui.node("icon", { name = if show.private then "lock" else ICON[show.files[1].kind], tone = "muted" }),
		ui.node("col", { key = "text", gap = "none", grow = 1, basis = 0 }, { words.plain(show.title), words.muted(words.dots({ WHY[gone(vs, show)], show.settled and show.settled.why, words.when(show.at) }, 3)) }),
	})
end

--- A thing that asks them something waits, lies on the shelf, is only to look at, or is over. In the order they were shown.
local function sorted(vs): { [string]: { any } }
	local lists = { asks = {}, held = {}, only = {}, over = {} }
	for _, show in vs.shows do
		local why = gone(vs, show)
		table.insert(lists[if why == "held" then "held" elseif why then "over" elseif show.ask then "asks" else "only"], show)
	end
	return lists
end

--- Those that wait for their answer.
function look.asking_now(vs): { any }
	return sorted(vs).asks
end

--- How many wait for their answer.
function look.asking(vs): number
	return if vs.shape then #sorted(vs).asks else 0
end

--- Their answers to one line of it, or to all of what has no lines (`ids` is ""). `opened` has it on screen, with the field for words below.
function answers(vs, h, show, ids: string, title: string, opened: boolean?): any
	local id, busy = show.id, vs.busy[show.id] == true
	local name = `{id}:{ids}`
	local where = `{name}:`
	-- All of a review can be held, and talked about. What is to be done is said to each line.
	local whole = show.parts ~= nil and ids == ""
	local buttons = words.nodes(
		if whole then ui.button(`Open the {#show.parts}`, { key = "review", icon = "list-checks", actions = { click = `review={id}` } }) elseif show.choose and opened then nil elseif show.choose then ui.button("Open and choose", { key = "open", icon = "arrow-right", actions = { click = h.tap("show", id) } }) else ui.button("Go", { key = "go", icon = "send", disabled = busy, aria = `Go: {title}`, actions = { click = h.tap("show", `go:{where}`) } }),
		ui.button("Hold", { key = "hold", icon = "clock", on = vs.times == name, disabled = busy, actions = { click = h.tap("show", `times:{name}:`) } }),
		if opened then nil else ui.button("Talk", { key = "talk", icon = "message", actions = { click = h.tap("show", `talk:{name}:`) } }),
		if whole then nil else ui.button("No", { key = "no", variant = "quiet", disabled = busy, aria = `No: {title}`, actions = { click = h.tap("show", `no:{where}`) } })
	)
	local times = nil
	if vs.times == name then
		local list = {}
		for i, time in needs.times() do
			list[i] = ui.button(time.label, { key = `time{i}`, disabled = busy, actions = { click = h.tap("show", `hold:{where}{time.until_}`) } })
		end
		table.insert(list, ui.button("Without a day", { key = "none", disabled = busy, actions = { click = h.tap("show", `hold:{where}`) } }))
		times = ui.node("row", { key = "times", gap = "sm", wrap = true }, list)
	end
	return ui.node("col", { key = "answers", gap = "sm" }, words.nodes(ui.node("row", { key = "do", role = "huskyline.judge", gap = "xs", align = "center", wrap = true }, buttons), times))
end

--- What was answered to a line, in a word or two.
local function stands(one): string?
	return if one.how == "go" then "In Work" elseif one.how == "no" then "No" elseif one.how == "hold" then `Held, {words.when(one["until"])}` else nil
end

local function part_names(list): string
	local names = {}
	for i, part in list do
		names[i] = part.id
	end
	local last = table.remove(names)
	return if #names > 0 then `{table.concat(names, ", ")} and {last}` else last or ""
end

--- One that asks: its picture, the question, what a Go starts, and the answers. A review leads to its lines.
local function asks(vs, h, show): any
	local still = if show.private then nil else sheet.picture(h.sheets(), h, show.files[1].still)
	local new = talk.new_in(h.sheets().talk, `show:{show.id}`)
	local open = if show.parts then #show.stand.open else 0
	local act = if show.parts then `review={show.id}` else h.tap("show", show.id)
	return ui.node("card", { key = `ask-{show.id}`, min = { w = 1 } }, { ui.node("col", { key = "all", gap = "sm" }, words.nodes(
		ui.node("row", { key = "in", role = "huskyline.look.in", gap = "md", align = "start", actions = { click = act } }, words.nodes(
			if still then ui.node("col", { key = "picture", max = { w = 0.2 } }, { ui.node("image", { key = "still", blob = still, alt = show.title, max = { h = "4lines" }, actions = { click = act } }) }) else ui.node("icon", { name = if show.private then "lock" elseif show.parts then "list-checks" else ICON[show.files[1].kind], tone = "muted" }),
			ui.node("col", { key = "text", gap = "xs", grow = 1, basis = 0 }, words.nodes(
				words.plain(show.ask, "strong"),
				words.muted(words.dots({ show.project, if show.parts then (if open == #show.parts then `{open} parts, none answered yet` else `{open} of {#show.parts} still open`) else what(show), words.when(show.at) }, 4)),
				if show.go and not show.parts then words.muted(`Go: {show.go}`) else nil,
				if show.back then words.plain("You held it until now.", "accent") else nil,
				if new then words.plain("The lead answered you", "accent") else nil
			)),
			ui.node("icon", { key = "open", name = "arrow-right", tone = "muted" })
		)),
		answers(vs, h, show, "", show.ask)
	)) })
end

--- The lines of a review, each with its own answer. The first open one is unfolded, and after an answer the next.
function look.review(vs, h, id: string): { any }?
	local show
	for _, one in vs.shows do
		show = if one.id == id then one else show
	end
	if not show or not show.parts then
		return nil
	end
	local open, first = {}, nil
	for _, part in show.parts do
		if not part.how then
			first = first or part.id
			table.insert(open, part)
		end
	end
	local at = vs.part or first
	local nodes = {
		ui.node("text", { key = "title", spans = { ui.span(show.ask, "title") } }),
		words.muted(`Go: {show.go}`),
		ui.node("row", { key = "whole", gap = "sm", wrap = true }, { ui.button("Read the report", { key = "read", icon = ICON[show.files[1].kind], actions = { click = h.tap("show", show.id) } }), h.talk_button(`show:{show.id}`) }),
	}
	local rest, lines = {}, {}
	for _, part in show.parts do
		local said = stands(part)
		if part.id ~= at then
			table.insert(lines, ui.node("card", { key = `part-{part.id}`, min = { w = 1 }, actions = { click = `part={part.id}` } }, { ui.node("row", { key = "in", gap = "sm", align = "center" }, words.nodes(
				words.muted(part.id),
				ui.node("col", { key = "text", grow = 1, basis = 0 }, { if said then words.muted(part.title) else words.plain(part.title) }),
				if said then ui.text({ ui.span(said, if part.how == "go" then "success" elseif part.how == "hold" then "warning" else "muted") }) else ui.node("icon", { name = "chevron-down", tone = "muted" })
			)) }))
			if not said then
				table.insert(rest, part)
			end
			continue
		end
		table.insert(lines, ui.node("card", { key = `part-{part.id}`, selected = true, min = { w = 1 } }, { ui.node("col", { key = "in", gap = "sm" }, words.nodes(
			ui.node("row", { key = "top", gap = "sm", align = "start" }, { words.muted(part.id), ui.node("col", { key = "text", gap = "xs", grow = 1, basis = 0 }, words.nodes(
				words.plain(part.title, "strong"),
				words.muted(part.line),
				if said then words.plain(`Your answer: {said}`, "accent") elseif part.back then words.plain("You held it until now.", "accent") else nil
			)) }),
			answers(vs, h, show, part.id, part.title)
		)) }))
	end
	table.insert(nodes, ui.node("col", { key = "lines", gap = "sm" }, lines))
	if #rest > 1 then
		local ids = {}
		for i, part in rest do
			ids[i] = part.id
		end
		local not_yet = #rest < #open
		table.insert(nodes, ui.node("row", { key = "rest" }, { ui.button(`Go for {part_names(rest)}{if not_yet then `, not yet {at}` else ""}`, { key = "go-rest", icon = "send", disabled = vs.busy[id] == true, actions = { click = h.tap("show", `go:{id}:{table.concat(ids, ",")}:`) } }) }))
	elseif #open == 0 then
		table.insert(nodes, words.muted("All of it is answered. Tap a line to change your answer."))
	end
	return nodes
end

--- One that is held: when it comes back, and what would bring it back now.
local function held(vs, h, show): any
	return ui.node("row", { key = `held-{show.id}`, gap = "sm", align = "center" }, {
		ui.node("col", { key = "text", gap = "none", grow = 1, basis = 0, actions = { click = if show.parts then `review={show.id}` else h.tap("show", show.id) } }, { words.plain(show.ask, "strong"), words.muted(words.dots({ show.project, `back {words.when(show.stand["until"])}` }, 2)) }),
		if show.parts then ui.button("Open", { key = "review", size = "sm", actions = { click = `review={show.id}` } }) else ui.button("Bring back now", { key = "back", size = "sm", disabled = vs.busy[show.id] == true, actions = { click = h.tap("show", `wake:{show.id}::`) } }),
	})
end

--- What Decide shows of all this: what asks, what is held, what is only to look at, and what is over.
function look.decide(vs, h): { asks: { any }, held: { any }, earlier: () -> { any } }
	local lists = sorted(vs)
	local shown = { asks = {}, held = {} }
	for i, show in lists.asks do
		shown.asks[i] = asks(vs, h, show)
	end
	for i, show in lists.held do
		shown.held[i] = held(vs, h, show)
	end
	-- Drawn only once they open it. What was made for the same request is one matter: the newest, and the older ones behind it.
	shown.earlier = if #lists.only + #lists.over == 0 then nil else function()
		local parts, by, order = {}, {}, {}
		for _, show in lists.only do
			local key = show.request or show.id
			if not by[key] then
				by[key] = {}
				table.insert(order, key)
			end
			table.insert(by[key], show)
		end
		local only = {}
		for i, key in order do
			local group = by[key]
			local first = look.small(vs, h, group[1], true)
			only[i] = if #group == 1 then first else ui.node("col", { key = `same-{key}`, gap = "xs" }, { first, h.fold(`look-{key}`, `{#group - 1} older for the same`, function()
				local older = {}
				for n = 2, #group do
					older[n - 1] = look.small(vs, h, group[n], true)
				end
				return { ui.node("col", { key = "list", gap = "sm" }, older) }
			end) })
		end
		if #only > 0 then
			table.insert(parts, ui.node("col", { key = "only", gap = "sm" }, { ui.text({ ui.span("Only to look at", "muted strong") }), table.unpack(only) }))
		end
		local before = {}
		for i = 1, math.min(#lists.over, BEFORE) do
			before[i] = before_line(vs, h, lists.over[i])
		end
		if #before > 0 then
			table.insert(parts, ui.node("col", { key = "before", gap = "sm" }, { ui.text({ ui.span("Answered and seen", "muted strong") }), table.unpack(before) }))
		end
		return parts
	end
	return shown
end

--- What waits for their word at one request: the things that ask, and of a review how many of its lines are open.
function look.waits(vs, request: { id: string, show: string? }): { { id: string, line: string } }
	local list = {}
	for _, show in sorted(vs).asks do
		if show.request == request.id or show.id == request.show then
			table.insert(list, { id = show.id, line = if show.parts then `{#show.stand.open} of {#show.parts} wait for you in Decide` else `“{show.ask}” waits for you in Decide` })
		end
	end
	return list
end

--- The next one that asks and was not passed over, for whoever goes through them one by one, and how many are left.
function look.next(vs, h, passed: { [string]: boolean }): (any?, number)
	local first, left = nil, 0
	for _, show in sorted(vs).asks do
		if not passed[show.id] then
			first = first or show
			left += 1
		end
	end
	return first and ui.node("col", { key = "one", gap = "md", max = { w = "80ch" } }, {
		asks(vs, h, first),
		ui.node("row", { key = "pass" }, { ui.button("Not now, show the next", { key = "next", icon = "arrow-right", variant = "quiet", actions = { click = `pass={first.id}` } }) }),
	}), left
end

--- What belongs to one request, seen or not.
function look.of(vs, h, request: string): any?
	local nodes = {}
	for _, show in vs.shows do
		if show.request == request then
			table.insert(nodes, look.small(vs, h, show))
		end
	end
	return if #nodes > 0 then ui.node("col", { key = "look", gap = "sm" }, { ui.text({ ui.span("Look", "muted strong") }), table.unpack(nodes) }) else nil
end

local function find(vs, id: string): any?
	for _, show in vs.shows do
		if show.id == id then
			return show
		end
	end
	return nil
end

local function open(vs, h, show)
	if not show.gone then
		vs.kept[show.id] = true
	end
	h.sheet({ id = `show:{show.id}`, title = show.title, files = show.files, private = show.private, look = "/owner/show-look", open = "/owner/show-open", foot = function()
		return judge(vs, h, find(vs, show.id) or show, #show.files > 1)
	end, seen = function()
		look.load(vs, h, h.render)
	end })
end

--- Sends one of their taps. What it changes stands there at once, and as it was when it came to nothing. `done` hears whether it went.
local function send(vs, h, id: string, where: string, body, mine: string?, done: ((boolean) -> ())?)
	local was = vs.mine[id]
	vs.turn += 1
	vs.busy[id], vs.mine[id] = true, mine
	h.moved("needs")
	h.as_owner(where, body, function(_, problem)
		vs.busy[id] = nil
		if problem then
			vs.mine[id] = was
			h.toast("error", problem)
		end
		if done then
			done(problem == nil)
		end
		look.load(vs, h, h.render)
		h.render()
	end)
end

--- Undo of a tap that may still be on its way: then it follows as soon as that is there.
local function undo_of(vs, id: string, message: string, back: () -> ()): () -> ()
	return function()
		if vs.busy[id] then
			vs.undone[message] = true
		else
			back()
		end
	end
end

--- Shows their answer at once, as the server will say it.
local function put(show, ids: { string }, how: string?, until_: number?)
	local new = table.clone(show)
	if show.parts then
		new.parts = {}
		for i, part in show.parts do
			new.parts[i] = if table.find(ids, part.id) then { id = part.id, title = part.title, line = part.line, how = how, ["until"] = until_ } else part
		end
	else
		new.how, new["until"], new.back = how, until_, nil
	end
	local open, first = {}, nil
	for _, one in new.parts or { new } do
		if not one.how then
			table.insert(open, one.id)
		elseif one.how == "hold" then
			first = math.min(first or math.huge, one["until"])
		end
	end
	new.stand = { open = open, state = if #open > 0 then "asks" elseif first then "held" else "answered", ["until"] = first }
	new.gone = if #open > 0 then nil else new.stand.state
	-- The server counts each change, and the next tap says which one it saw.
	new.turn = (show.turn or 0) + 1
	return new
end

local HOLD_DAYS = 30

local function stand(vs, one)
	for i, other in vs.shows do
		if other.id == one.id then
			vs.shows[i] = one
		end
	end
end

--- One tap: Go, Hold or No to one line, to several, or to all of it.
local function answer(vs, h, show, how: string, ids: { string }?, until_: string?)
	local id = show.id
	local at = if until_ and until_ ~= "" then words.at(until_) else nil
	-- The same tap once more, whose answer got lost, is the same answer.
	local try = `{id} {how} {ids and table.concat(ids, ",")} {until_}`
	local message = vs.tries[try] or string.sub(h.new_word(), 1, 12)
	local lines = ids or if show.parts then show.stand.open else {}
	vs.tries[try] = message
	stand(vs, put(show, lines, how, if how == "hold" then at or words.now() + HOLD_DAYS * 86_400_000 else nil))
	vs.times, vs.part = nil, nil
	local function back()
		local before = table.clone(show)
		before.turn = (show.turn or 0) + 2
		stand(vs, before)
		send(vs, h, id, "/owner/show-unanswer", { id = id, message = message }, nil, function()
			h.reload("requests")
		end)
	end
	local take_away = h.offer_undo(if how == "go" then (if #lines > 1 then `{#lines} moved to Work` else "Moved to Work")
		elseif how == "hold" then (if at then `On hold until {words.when(at)}` else `On hold. It asks again in {HOLD_DAYS} days`)
		else "No. It lies under Earlier", undo_of(vs, id, message, back))
	send(vs, h, id, "/owner/show-answer", { id = id, parts = if show.parts and ids then tern.json.array(ids) else nil, how = how, ["until"] = at, message = message, turn = show.turn }, nil, function(went)
		if not went then
			vs.undone[message] = nil
			stand(vs, show)
			take_away()
			return
		end
		vs.tries[try] = nil
		if vs.undone[message] then
			vs.undone[message] = nil
			back()
		end
		h.reload("requests")
	end)
end

function look.tap(vs, h, arg: string)
	local act, on, ids, rest = string.match(arg, "^(%a+):(show%-%x+):([%d,]*):(.*)$")
	local asked = on and find(vs, on)
	if asked and vs.busy[on] then
		return
	elseif asked and act == "times" then
		local name = `{on}:{ids}`
		vs.times = if vs.times == name then nil else name
		return
	elseif asked and act == "talk" then
		look.change(vs, h, on, ids)
		return
	elseif asked and (act == "go" or act == "hold" or act == "no" or act == "wake") then
		local there = h.sheets()
		if there.thing and there.thing.id == `show:{on}` then
			sheet.act(there, h, "close")
		end
		if act == "wake" then
			send(vs, h, on, "/owner/show-wake", { id = on }, nil, function(went)
				if went then
					h.toast("success", "Back on Decide")
				end
			end)
		else
			answer(vs, h, asked, act, if ids ~= "" then string.split(ids, ",") else nil, rest)
		end
		return
	end
	local review = string.match(arg, "^review:(.+)$")
	if review then
		sheet.act(h.sheets(), h, "close")
		h.go("needs", review)
		return
	end
	local how, id = string.match(arg, "^(%a+):(.+)$")
	local show = find(vs, id or arg)
	if not show then
		return
	elseif not how then
		open(vs, h, show)
		return
	elseif vs.busy[id] then
		return
	end
	local vs_sheet = h.sheets()
	if vs_sheet.thing and vs_sheet.thing.id == `show:{id}` then
		sheet.act(vs_sheet, h, "close")
	end
	local message = string.sub(h.new_word(), 1, 12)
	local function back()
		send(vs, h, id, "/owner/show-back", { id = id, message = if how == "good" then message else nil }, nil)
	end
	local take_away = h.offer_undo(if how == "good" then "Looks good. It lies under Earlier" else "Put away. It lies under Earlier", undo_of(vs, id, message, back))
	send(vs, h, id, "/owner/show-judge", { id = id, how = how, message = if how == "good" then message else nil }, how, function(went)
		if not went then
			take_away()
		elseif vs.undone[message] then
			back()
		end
		vs.undone[message] = nil
	end)
end

--- "Change something" and "Talk": its talk, with the field ready. It decides nothing. `part` is the line of a review it is about.
function look.change(vs, h, id: string, part: string?)
	local show, there = find(vs, id), h.sheets().thing
	if show then
		if not there or there.id ~= `show:{id}` then
			open(vs, h, show)
		end
		local field = talk.field_of(`show:{id}`)
		if part and part ~= "" and h.typed(field) == "" then
			h.type(field, `About {part}: `)
		end
		h.start_typing(field, `layer.sheet.foot.say.row.field-{field}`)
	end
end

return look
