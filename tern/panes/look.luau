-- "Look": what the lead and agents made for the owner to see. On Today what they have said nothing to yet, at a request what belongs to
-- it, and on a tap all of it over the page (sheet.luau). Whether one still stands there says the server alone (src/shows.mjs).

local ui = tern.ui
local sheet = require("./sheet")
local talk = require("./talk")
local words = require("./words")

local FIRST = 3
--- So many of those that are gone stand in one fold. The others are at their requests.
local BEFORE = 30
local look = {}

function look.new()
	return { shows = {}, mine = {}, busy = {} }
end

function look.load(vs, h, done)
	h.as_owner("/owner/shows", {}, function(answer, problem)
		if type(answer) == "table" and type(answer.shows) == "table" then
			local new = {}
			for i, show in answer.shows do
				new[i] = `{show.id} {show.gone}`
			end
			local shape = table.concat(new, " ")
			if vs.shape and vs.shape ~= shape then
				h.moved("today")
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
	return vs.mine[show.id] or show.gone
end

local WHY = { good = "You said it looks good", decided = "You decided about it", newer = "There is a newer one", away = "Put away" }

--- What they can say to one of them, the same on its card and at the foot of its sheet.
local function judge(vs, h, show): any
	local why = gone(vs, show)
	return ui.node("row", { key = "judge", role = "huskyline.judge", gap = "xs", align = "center", wrap = true }, words.nodes(
		if why == "good" then words.muted(`{WHY.good}.`) else ui.button("Looks good", { key = "good", icon = "check", disabled = vs.busy[show.id] == true, actions = { click = h.tap("show", `good:{show.id}`) } }),
		h.raising("lookchange", show.id, nil, "Change something", {}),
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
		ui.node("col", { key = "text", gap = "none", grow = 1, basis = 0 }, { words.plain(show.title), words.muted(words.dots({ WHY[gone(vs, show)], words.when(show.at) }, 2)) }),
	})
end

--- On Today: what they have said nothing to yet, and folded what they had before.
function look.card(vs, h): any?
	local standing, before = {}, {}
	for _, show in vs.shows do
		if not gone(vs, show) then
			table.insert(standing, show)
		elseif #before < BEFORE then
			table.insert(before, before_line(vs, h, show))
		end
	end
	if #standing == 0 and #before == 0 then
		return nil
	end
	local nodes = if #standing > 0 then { ui.rule("Look") } else {}
	for i = 1, math.min(#standing, FIRST) do
		table.insert(nodes, look.small(vs, h, standing[i], true))
	end
	if #standing > FIRST then
		local more = {}
		for i = FIRST + 1, #standing do
			table.insert(more, look.small(vs, h, standing[i], true))
		end
		table.insert(nodes, h.fold("look-more", `{#more} more`, { ui.node("col", { key = "list", gap = "sm" }, more) }))
	end
	if #before > 0 then
		table.insert(nodes, h.fold("look-before", `Seen before · {#before}`, { ui.node("col", { key = "list", gap = "sm" }, before) }))
	end
	return ui.node("col", { key = "look", gap = "sm" }, nodes)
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
	h.sheet({ id = `show:{show.id}`, title = show.title, files = show.files, private = show.private, look = "/owner/show-look", open = "/owner/show-open", foot = function()
		return judge(vs, h, find(vs, show.id) or show)
	end, seen = function()
		look.load(vs, h, h.render)
	end })
end

--- Sends one of their taps. What it changes stands there at once, and as it was when it came to nothing.
local function send(vs, h, id: string, where: string, body, mine: string?, failed: (() -> ())?)
	if vs.busy[id] then
		return
	end
	local was = vs.mine[id]
	vs.busy[id], vs.mine[id] = true, mine
	h.moved()
	h.as_owner(where, body, function(_, problem)
		vs.busy[id] = nil
		if problem then
			vs.mine[id] = was
			h.toast("error", problem)
			if failed then
				failed()
			end
			h.render()
			return
		end
		look.load(vs, h, function()
			vs.mine[id] = nil
			h.render()
		end)
	end)
end

function look.tap(vs, h, arg: string)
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
	local message = if how == "good" then string.sub(h.new_word(), 1, 12) else nil
	local take_away
	send(vs, h, id, "/owner/show-judge", { id = id, how = how, message = message }, how, function()
		take_away()
	end)
	take_away = h.offer_undo(if how == "good" then "Looks good" else "Put away", function()
		send(vs, h, id, "/owner/show-back", { id = id, message = message }, nil)
	end)
end

--- "Change something": its talk, with the field ready. It decides nothing.
function look.change(vs, h, id: string)
	local show, there = find(vs, id), h.sheets().thing
	if show then
		if not there or there.id ~= `show:{id}` then
			open(vs, h, show)
		end
		local field = talk.field_of(`show:{id}`)
		h.start_typing(field, `layer.sheet.foot.say.row.field-{field}`)
	end
end

return look
