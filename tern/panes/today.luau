-- "Today": what matters now, in a few lines, each leading to where it is dealt with.

local ui = tern.ui
local CARDS = require("./cards")
local look = require("./look")
local needs = require("./needs")
local releases = require("./releases")
local rows = require("./rows")
local words = require("./words")

--- Of what is running, and of what is being done with their answers, only the first few.
local RUNNING = 5

local today = { id = "today", label = "Today", title = "Today", slow = true, holds = "needs", private = true }

function today.new(saved)
	local vs = { busy = {}, read = {}, data = {}, cards = {} }
	for _, card in CARDS do
		vs.cards[card.id] = card.new(saved and saved.cards and saved.cards[card.id])
	end
	return vs
end

function today.save(vs)
	local cards = {}
	for _, card in CARDS do
		cards[card.id] = card.save and card.save(vs.cards[card.id])
	end
	return { cards = cards }
end

--- What a card may use: the same as a view, with taps that find their way back to it.
local function own(h, card)
	return setmetatable({
		tap = function(verb: string, arg: string?)
			return h.tap("card", `{card.id}:{verb}:{arg or ""}`)
		end,
		act = function(verb: string, arg: string?)
			return `card={card.id}:{verb}:{arg or ""}`
		end,
	}, { __index = h })
end

--- Hands a tap to the card it is for.
local function to_card(vs, h, what: string, arg: string)
	local id, verb, rest = string.match(arg, "^([%w%-]+):([%a_]+):(.*)$")
	for _, card in CARDS do
		if card.id == id and card[what] then
			card[what](vs.cards[id], own(h, card), verb, rest)
		end
	end
end

--- A problem that is gone is new again when it comes back. Only a reading that reached everything can say so.
local function forget_gone(brief, h)
	local seen = h.seen()
	if not seen or #seen.problems == 0 then
		return
	end
	local now = {}
	for _, one in brief.sections do
		for _, item in if one.title == "Production problems" then one.items else {} do
			if item.unchecked then
				return
			end
			now[item.text] = item.real
		end
	end
	local still = {}
	for _, text in seen.problems do
		if now[text] then
			table.insert(still, text)
		end
	end
	if #still < #seen.problems then
		h.saw(seen.at, still)
	end
end

function today.load(vs, h, done, asked: boolean)
	look.load(h.look(), h, h.render)
	-- A card that has nothing, or cannot be read, is not there. It never holds up the page.
	for _, card in CARDS do
		card.load(vs.cards[card.id], own(h, card), h.render, asked)
	end
	local left = 2
	local function one()
		left -= 1
		if left == 0 then
			-- A part that fails is named on the page. Only when all do is Huskyline itself gone.
			done(vs.read.brief and vs.read.workView)
		else
			h.render()
		end
	end
	local function take(name: string)
		return function(value, problem)
			vs[name], vs.read[name] = value or vs[name], problem
			one()
		end
	end
	h.ask("brief", {}, function(value, problem)
		if value and not problem then
			forget_gone(value, h)
		end
		take("brief")(value, problem)
	end)
	h.ask("workView", {}, take("workView"))
	-- The first reading takes a while, and the page does not wait for it.
	h.ask("train", {}, function(value)
		if value then
			vs.train = releases.sound(value)
			h.render()
		end
	end)
end

--- The part of the briefing whose title begins like this. The others have a tab of their own.
local function section(vs, title: string)
	for _, one in if vs.brief then vs.brief.sections else {} do
		if string.sub(one.title, 1, #title) == title then
			return one.items
		end
	end
	return {}
end

--- What broke or got finished since they last looked, on whichever device. Every problem new to them is named here, however
--- many; the lead sees to it all the same. What cannot be read just now hides none of the rest.
local function since(vs, h): any
	local seen, work = h.seen(), vs.workView
	if not seen then
		return nil
	end
	local list = {}
	vs.problems = {}
	for i, item in section(vs, "Production problems") do
		if item.real then
			table.insert(vs.problems, item.text)
			if not table.find(seen.problems, item.text) then
				table.insert(list, rows.row(`p{i}`, item.text, "", words.dots({ item.meta, "The lead has been told" }, 2), words.nodes(rows.link(item.url))))
			end
		end
	end
	for i, one in if work then work.waiting else {} do
		if one.failedRelease and one.since > seen.at then
			table.insert(list, rows.row(`r{i}`, one.text, "", "It may not have gone out. The lead is looking at it.", { ui.button("Show", { size = "sm", actions = { click = `go=jobs:{one.id}` } }) }))
		end
	end
	local finished = if work then work.doneSince or work.done else {}
	local ended = {}
	for i, one in finished do
		if one.since > seen.at then
			table.insert(ended, ui.node("row", { key = `d{i}`, gap = "sm", align = "start" }, {
				ui.node("icon", { name = "check", tone = "success" }),
				ui.node("col", { key = "text", gap = "xs", grow = 1, basis = 0 }, { words.plain(one.text), words.muted(words.dots({ one.project, words.when(one.since) }, 2)) }),
			}))
		end
	end
	if #ended > 0 then
		table.insert(list, table.remove(ended, 1))
	end
	if #ended > 0 then
		table.insert(list, h.fold("finished", `and {#ended} more finished`, ended))
	end
	if #list == 0 then
		return nil
	end
	table.insert(list, 1, ui.node("row", { key = "head", gap = "sm", justify = "between", align = "center" }, {
		words.muted(`Since you last looked, {words.when(seen.at)}`),
		ui.button("Seen", { size = "sm", variant = "quiet", icon = "check", actions = { click = h.tap("seen") } }),
	}))
	return ui.node("col", { key = "since", gap = "md" }, list)
end

function today.view(vs, h): { any }
	local waits = h.count("needs")
	local nodes = { h.head("Today", `{os.date("%A, %B")} {os.date("*t").day}`, { h.refresh() }) }
	local first = needs.first(h.state("needs"), h)
	if first then
		table.insert(nodes, first)
		if waits > 1 then
			table.insert(nodes, ui.button(`{waits - 1} more for you`, { key = "more", icon = "arrow-right", variant = "quiet", actions = { click = "go=needs" } }))
		end
	end
	table.insert(nodes, needs.doing(h.state("needs"), h, RUNNING))
	table.insert(nodes, look.card(h.look(), h))
	for _, card in CARDS do
		local node = card.card(vs.cards[card.id], own(h, card))
		if node then
			table.insert(nodes, ui.node("col", { key = `card-{card.id}` }, { node }))
		end
	end
	-- On the left what needs them, beside it what goes on by itself. On a narrow screen one below the other.
	local aside = {}
	local new = since(vs, h)
	if new then
		table.insert(aside, new)
	end
	if vs.train then
		-- What cannot be drawn of it takes nothing else of Today away.
		local fine, soon, went = pcall(releases.lines, vs.train, h)
		if fine then
			table.insert(aside, soon)
			table.insert(aside, went)
		end
	end
	if h.broad and vs.workView and #vs.workView.now > 0 then
		local running = {}
		for i = 1, math.min(#vs.workView.now, RUNNING) do
			local one = vs.workView.now[i]
			running[i] = rows.row(`w{i}`, one.text, "", one.project)
		end
		table.insert(running, 1, ui.rule(`Running · {#vs.workView.now}`))
		table.insert(running, ui.button("See all", { key = "all", size = "sm", variant = "quiet", icon = "arrow-right", actions = { click = "go=jobs" } }))
		table.insert(aside, ui.node("col", { key = "running", gap = "md" }, running))
	end
	local handled = {}
	-- The routines hand these to the lead by themselves. One they have not seen stands above.
	local seen = h.seen()
	for _, item in section(vs, "Production problems") do
		if item.unchecked then
			table.insert(handled, { text = item.text, who = item.meta })
		elseif item.real and (not new or table.find(seen.problems, item.text)) then
			table.insert(handled, { text = item.text, who = words.dots({ item.meta, "The lead has been told" }, 2) })
		end
	end
	for _, item in section(vs, "Needs you") do
		-- What waits on them stands on Needs; the rest is the lead's to clean up.
		if item.tab ~= "todos" then
			table.insert(handled, { text = item.text, who = words.dots({ item.meta, "For the lead to clean up" }, 2) })
		end
	end
	if vs.read.brief then
		table.insert(handled, { text = "Could not read what is going on", who = `{vs.read.brief} It will be read again in a few minutes.` })
	end
	if vs.brief or #handled > 0 then
		table.insert(nodes, rows.calm(h, if first then rows.fine(#handled) else `Nothing needs you. {rows.fine(#handled)}`, handled))
	else
		table.insert(nodes, ui.node("shimmer", { key = "calm", text = "Reading what is going on…" }))
	end
	if h.broad then
		return { ui.node("row", { key = "page", gap = "lg", align = "start", max = { w = "220ch" } }, {
			ui.node("col", { key = "main", gap = "lg", grow = 3, basis = 0 }, nodes),
			ui.node("col", { key = "aside", gap = "lg", grow = 2, basis = 0 }, aside),
		}) }
	end
	-- The calm line stays the last.
	local calm = table.remove(nodes)
	table.move(aside, 1, #aside, #nodes + 1, nodes)
	table.insert(nodes, calm)
	return { ui.node("col", { key = "page", gap = "lg", max = { w = "110ch" } }, nodes) }
end

function today.tap(vs, h, verb: string, arg: string)
	if verb == "card" then
		to_card(vs, h, "tap", arg)
	elseif verb == "seen" and vs.workView then
		-- Problems that could not be read just now stay as they were.
		h.saw(vs.workView.lookedAt, if vs.brief then vs.problems else h.seen().problems)
	else
		needs.tap(h.state("needs"), h, verb, arg)
	end
end

function today.act(vs, h, verb: string, arg: string)
	if verb == "card" then
		to_card(vs, h, "act", arg)
	elseif verb == "go" then
		local at, id = string.match(arg, "^([^:]+):?(.*)$")
		h.go(at, if id ~= "" then id else nil)
	elseif verb == "open" then
		h.open(arg)
	else
		needs.act(h.state("needs"), h, verb, arg)
	end
end

return today
