-- "Today": one screen. The lead's sentence, what waits for the owner's word, what the lead answered, what is new, and the meetings of the day.
-- Nothing stands here that asks nothing of them and changes nothing for them: what runs, counts and health are on Work and System.

local ui = tern.ui
local cards = require("./cards")
local look = require("./look")
local needs = require("./needs")
local sheet = require("./sheet")
local talk = require("./talk")
local words = require("./words")

--- So many of each kind, the rest as a number that leads to them.
local MOST = 3
--- Of what the lead answered fewer, as it asks for nothing.
local ANSWERS = 2

local today = { id = "today", label = "Today", title = "Today", holds = "needs", private = true }

function today.new(saved)
	-- `held` is the lead's answers as they stood at this visit: one they read stays at its place until they leave.
	return { cards = cards.new(cards.today, saved and saved.cards), held = {} }
end

--- They went to another tab.
function today.leave(vs)
	vs.held = {}
end

function today.save(vs)
	return { cards = cards.save(cards.today, vs.cards) }
end

function today.load(vs, h, done, asked: boolean)
	look.load(h.look(), h, h.render)
	cards.load(cards.today, vs.cards, h, asked)
	h.ask("requests", {}, function(data, problem)
		vs.data = data or vs.data
		done(problem)
	end)
end

--- One thing in a line that opens it: what it is, a few words, and its picture when there is one.
local function line(key: string, icon: string, title: string, about: string, click: string, still: string?, button: any?): any
	return ui.node("row", { key = key, role = "huskyline.today.line", gap = "sm", align = "center", actions = { click = click } }, words.nodes(
		if still then ui.node("image", { key = "still", role = "huskyline.today.still", blob = still, alt = title, actions = { click = click } }) else ui.node("col", { key = "sign", role = "huskyline.today.sign", align = "center" }, { ui.node("icon", { name = icon, tone = "muted" }) }),
		ui.node("col", { key = "text", role = "huskyline.today.text", gap = "none", grow = 1, basis = 0 }, words.nodes(ui.node("text", { key = "title", spans = { ui.span(title, "strong") }, lines = 1 }), if about ~= "" then ui.node("text", { key = "about", spans = { ui.span(about, "muted") }, lines = 1 }) else nil)),
		button or ui.node("icon", { key = "open", name = "arrow-right", tone = "muted" })
	))
end

--- One kind of thing: its name with what leads to the rest of it, and its lines in one card.
local function part(key: string, title: string, list: { any }, buttons: { any }): any
	return ui.node("col", { key = key, gap = "xs" }, {
		ui.node("row", { key = "head", gap = "sm", align = "center" }, { ui.node("col", { key = "name", grow = 1, basis = 0 }, { ui.text({ ui.span(title, "muted strong") }) }), table.unpack(buttons) }),
		ui.node("card", { key = "all", min = { w = 1 } }, { ui.node("col", { key = "list", gap = "xs" }, list) }),
	})
end

local function more(n: number, where: string, act: string): any
	return ui.button(`{n} more{where}`, { key = "more", size = "sm", variant = "quiet", icon = "arrow-right", actions = { click = act } })
end

--- What waits for their word. It is answered on Decide, where all of it stands.
local function for_you(h): any?
	local list, all = {}, h.count("needs")
	-- A yes that still needs their word in the chat is theirs to finish.
	for _, item in needs.unsaid(h.state("needs")) do
		all += 1
		if #list < MOST then
			table.insert(list, line(`f{#list + 1}`, "message", item.question, words.dots({ item.project, "waits for your word in the chat" }, 2), "go=requests"))
		end
	end
	for _, item in needs.waiting(h.state("needs")) do
		if #list < MOST then
			table.insert(list, line(`f{#list + 1}`, if item.kind == "todo" then "check" else "help", item.question, words.dots({ item.project, if item.kind == "approval" then "needs your yes" elseif item.kind == "todo" then "only you can do" else nil }, 2), `go=needs:{item.id}`))
		end
	end
	for _, show in look.asking_now(h.look()) do
		if #list < MOST then
			table.insert(list, line(`f{#list + 1}`, "help", show.ask, words.dots({ show.project, if show.parts then `{#show.stand.open} of {#show.parts} open` else nil }, 2), `go=needs:{show.id}`, sheet.picture(h.sheets(), h, not show.private and show.files[1].still or nil)))
		end
	end
	if #list == 0 then
		return nil
	end
	return part("yours", "For you", list, { if all > #list then more(all - #list, " on Decide", "go=needs") else nil })
end

--- What the lead answered and they have not read. All of them after a tap.
local function answers(vs, h): any?
	local all = vs.held
	for i, one in talk.waiting(h.talks()) do
		local at = nil
		for n, was in all do
			if was.id == one.id then
				at = n
			end
		end
		if at then
			all[at] = one
		else
			table.insert(all, math.min(i, #all + 1), one)
		end
	end
	local list = {}
	for i = 1, if vs.answers then #all else math.min(#all, ANSWERS) do
		list[i] = line(`a{i}`, "message", all[i].title, all[i].line, `thing={all[i].id}`)
	end
	return if #list > 0 then part("answers", "The lead answered", list, { if #all > #list then more(#all - #list, "", "answers=") else nil }) else nil
end

--- What got finished since they last looked. What can be looked at or tried comes first.
local function new(vs, h): any?
	local seen = h.seen()
	if not seen or not vs.data then
		return nil
	end
	local shown = {}
	for _, show in h.look().shows do
		if show.request and not show.private and not shown[show.request] and show.gone ~= "newer" then
			shown[show.request] = show
		end
	end
	local see, rest = {}, {}
	for _, from in { vs.data.open, vs.data.done } do
		for _, r in from do
			if r.over and r.state ~= "not" and r.since > seen.at then
				table.insert(if shown[r.id] or (r.result and r.result.link) then see else rest, r)
			end
		end
	end
	local function newest(a, b): boolean
		return a.since > b.since
	end
	table.sort(see, newest)
	table.sort(rest, newest)
	table.move(rest, 1, #rest, #see + 1, see)
	if #see == 0 then
		return nil
	end
	local list = {}
	for i = 1, math.min(#see, MOST) do
		local r = see[i]
		local show, link = shown[r.id], r.result and r.result.link
		list[i] = line(`n{i}`, "check", r.title, words.dots({ r.project, if r.result then r.result.text else r.label }, 2), if show then h.tap("show", show.id) else `go=requests:{r.id}`, if show then sheet.picture(h.sheets(), h, show.files[1].still) else nil,
			if link and not show then ui.button("Try it", { key = "try", size = "sm", actions = { click = `open={link}` } }) else nil)
	end
	return part("new", "New since you last looked", list, words.nodes(
		if #see > MOST then more(#see - MOST, "", "go=requests") else nil,
		ui.button("Seen", { key = "seen", size = "sm", variant = "quiet", icon = "check", actions = { click = h.tap("seen") } })
	))
end

function today.view(vs, h): { any }
	local prepared = vs.cards.ready.data
	local said = prepared and prepared.said
	local yours, answered, fresh = for_you(h), answers(vs, h), new(vs, h)
	local day = cards.draw(cards.today, vs.cards, h)
	local known = h.state("needs").data and h.look().shape
	local nodes = words.nodes(
		h.head("Today"),
		if said then ui.node("text", { key = "said", spans = { ui.span(said.text, "title") } }) else nil,
		yours, answered, fresh
	)
	table.move(day, 1, #day, #nodes + 1, nodes)
	if not known then
		table.insert(nodes, ui.node("shimmer", { key = "calm", text = "Reading what is going on…" }))
	elseif not yours and not answered and not fresh then
		table.insert(nodes, words.plain(if #day == 0 then "Nothing needs you, and nothing is new." else "Nothing else needs you, and nothing is new."))
	end
	return { ui.node("col", { key = "page", gap = "lg", max = { w = "80ch" } }, nodes) }
end

function today.tap(vs, h, verb: string, arg: string)
	if verb == "card" then
		cards.to(cards.today, vs.cards, h, "tap", arg)
	elseif verb == "seen" then
		h.saw(os.time() * 1000, h.seen().problems)
	else
		needs.tap(h.state("needs"), h, verb, arg)
	end
end

function today.act(vs, h, verb: string, arg: string)
	if verb == "card" then
		cards.to(cards.today, vs.cards, h, "act", arg)
	elseif verb == "go" then
		local at, id = string.match(arg, "^([^:]+):?(.*)$")
		h.go(at, if id ~= "" then id else nil)
	elseif verb == "answers" then
		vs.answers = true
	elseif verb == "open" then
		h.open(arg)
	else
		needs.act(h.state("needs"), h, verb, arg)
	end
end

return today
