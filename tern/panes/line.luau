-- The line on top of every tab. Enter only looks for what they wrote, in all of their things. Telling the lead or adding a todo
-- takes a tap, and the lead's answer comes back right here.

local ui = tern.ui
local rows = require("./rows")
local words = require("./words")

local TIMEOUT_MS = 30_000

local line = {}

function line.new()
	return { asks = {}, busy = {} }
end

--- What they told the lead, what came back, and when they last looked.
function line.load(vs, h)
	h.as_owner("/owner/state", {}, function(now)
		if type(now) == "table" and type(now.asks) == "table" and type(now.seen) == "table" then
			-- An answer that comes or goes moves all that is below it.
			local shape = tern.json.encode(tern.json.array(now.asks))
			if vs.shape and vs.shape ~= shape then
				h.moved()
			end
			local seen = tern.json.encode(now.seen)
			local new = vs.shape ~= shape or vs.seen_shape ~= seen
			vs.shape, vs.seen_shape, vs.asks, vs.seen = shape, seen, now.asks, now.seen
			if new then
				h.render()
			end
		end
	end)
end

function line.find(vs, h)
	local text = h.typed("line")
	if text == "" then
		line.close(vs)
		return
	end
	h.stop_typing()
	vs.text, vs.found, vs.problem = text, nil, nil
	h.as_owner("/owner/search", { text = text }, function(found, problem)
		if vs.text ~= text then
			return
		end
		if type(found) == "table" and type(found.memory) == "table" then
			vs.found = found
		else
			vs.problem = problem or "Huskyline gave an answer this pane cannot read."
		end
		h.render()
	end, TIMEOUT_MS)
end

function line.close(vs)
	vs.text, vs.found, vs.problem = nil, nil, nil
end

--- What stands above the tabs. `buttons` are those of the whole pane.
function line.top(vs, h, buttons: { any }): { any }
	local typed = h.typed("line")
	local nodes = { ui.node("row", { key = "line", gap = "sm", align = "center" }, words.nodes(
		-- A field alone keeps its width and would push the buttons off a phone.
		ui.node("col", { key = "in", grow = 1, basis = 0, min = { w = 0.2 } }, { h.field("line", { one = true, icon = "search", placeholder = "Find, or tell the lead" }) }),
		if vs.text then ui.button("", { key = "close", icon = "x", variant = "quiet", title = "Close", actions = { click = "line=close:" } }) elseif typed ~= "" then ui.button("Find", { key = "find", actions = { click = "line=find:" } }) else nil,
		table.unpack(buttons)
	)) }
	for _, ask in vs.asks do
		table.insert(nodes, ui.node("card", { key = `ask-{ask.id}`, min = { w = 1 } }, { ui.node("row", { key = "in", gap = "sm", align = "start" }, {
			ui.node("col", { key = "text", gap = "xs", grow = 1, basis = 0 }, {
				words.muted(`You: {ask.text}`),
				if ask.answer then words.plain(ask.answer) elseif ask.lost then words.plain("The lead chat was closed before it read this.") else ui.node("shimmer", { key = "waits", text = "The lead has it" }),
			}),
			ui.button("", { key = "away", icon = "x", size = "sm", variant = "quiet", title = "Put away", busy = vs.busy[ask.id], actions = { click = h.tap("line", `away:{ask.id}`) } }),
		}) }))
	end
	return nodes
end

--- What was found, in place of the tab until they close it. Nil while nothing is looked for.
function line.results(vs, h): { any }?
	if not vs.text then
		return nil
	end
	local nodes = {}
	local found = vs.found
	if vs.problem then
		table.insert(nodes, words.plain(vs.problem))
	elseif not found then
		table.insert(nodes, ui.node("shimmer", { key = "looking", text = "Looking…" }))
	else
		local function to(key: string, text: string, meta: string?, where: string)
			return ui.node("card", { key = key, min = { w = 1 }, actions = { click = `line=go:{where}` } }, { ui.node("col", { gap = "xs" }, words.nodes(words.plain(text), if meta and meta ~= "" then words.muted(meta) else nil)) })
		end
		local function group(key: string, title: string, list, make)
			local cards = {}
			for i, one in list do
				cards[i] = make(`g{i}`, one)
			end
			table.insert(nodes, rows.group(h, key, title, cards))
		end
		local known = found.memory
		group("pages", "You know", known.pages, function(key, p)
			return to(key, p.name, p.line, `memory:{p.kind}:{p.id}`)
		end)
		group("needs", "Needs you", found.needs, function(key, n)
			return to(key, n.text, n.project, `needs:{n.id}`)
		end)
		group("work", "Work", found.work, function(key, w)
			return to(key, w.text, words.dots({ w.project, w.state }, 2), `jobs:{w.id}`)
		end)
		group("todos", "Todos", found.todos, function(key, t)
			return to(key, t.text, t.area, `todos:{t.area}|{t.text}`)
		end)
		group("facts", "What happened", known.facts, function(key, f)
			return rows.row(key, f.text or `Something private ({f.private or "locked"})`, "", words.dots({ words.when(f.at), f.place }, 2), words.nodes(rows.link(f.url)))
		end)
		group("hits", "Reports and notes", known.hits, function(key, one)
			return rows.row(key, one.text, "", words.dots({ one.kind, if one.at then words.when(one.at) else nil, one.where }, 3))
		end)
		group("chats", "Chats", found.chats, function(key, c)
			return rows.row(key, c.title, "", words.dots({ c.agent, words.ago(c.at) }, 2), { ui.button("Go to it", { size = "sm", busy = vs.busy[c.id], actions = { click = h.tap("line", `chat:{c.id}`) } }) })
		end)
		if #nodes == 0 then
			table.insert(nodes, words.muted("Nothing of yours has these words in it."))
		end
		if known.problem then
			table.insert(nodes, words.muted(`Your memory was not searched: {known.problem}`))
		end
	end
	local add = {}
	for i, area in if found then found.areas else {} do
		add[i] = ui.button(`Todo for {area}`, { key = `add{i}`, icon = "plus", busy = vs.busy.add, actions = { click = h.tap("line", `add:{area}`) } })
	end
	table.insert(nodes, 1, ui.node("col", { key = "say", gap = "sm" }, {
		words.plain(`“{vs.text}”`, "strong"),
		ui.node("row", { key = "do", gap = "sm", wrap = true }, { ui.button("Give to the lead", { key = "tell", variant = "primary", icon = "send", busy = vs.busy.tell, actions = { click = h.tap("line", "tell:") } }), table.unpack(add) }),
	}))
	return nodes
end

--- It was dealt with, unless they have written something else since.
local function done(vs, h, text: string)
	if h.typed("line") == text then
		h.clear("line")
	end
	if vs.text == text then
		line.close(vs)
	end
end

--- What only their tap does.
function line.tap(vs, h, arg: string)
	local verb, id = string.match(arg, "^(%a+):(.*)$")
	local text = vs.text
	if verb == "tell" and text and not vs.busy.tell then
		-- The same words sent again, after no answer came, are the same message.
		if not vs.sending or vs.sending.text ~= text then
			vs.sending = { text = text, id = string.sub(h.new_word(), 1, 12) }
		end
		vs.busy.tell = true
		h.as_owner("/owner/tell", { id = vs.sending.id, text = text }, function(sent, problem)
			vs.busy.tell = nil
			if sent then
				vs.sending = nil
				done(vs, h, text)
				line.load(vs, h)
			else
				h.toast("error", problem)
			end
			h.render()
		end)
	elseif verb == "add" and text and not vs.busy.add then
		vs.busy.add = true
		h.ask("todoAdd", { area = id, text = text }, function(added, problem)
			vs.busy.add = nil
			if added then
				done(vs, h, text)
				h.toast("success", if added.number then `Added to {id} as number {added.number}` else `Added to {id}`)
				h.reload("todos")
			else
				h.toast("error", problem)
			end
			h.render()
		end)
	elseif verb == "chat" then
		rows.run(vs, h, id, "chatOpen", { id = id }, function(result)
			h.toast("success", result.opened)
		end)
	elseif verb == "away" then
		vs.busy[id] = true
		h.as_owner("/owner/away", { id = id }, function(_, problem)
			vs.busy[id] = nil
			if problem then
				h.toast("error", problem)
			end
			line.load(vs, h)
		end)
	end
end

function line.act(vs, h, arg: string)
	local verb, rest = string.match(arg, "^(%a+):(.*)$")
	if verb == "find" then
		line.find(vs, h)
	elseif verb == "close" then
		line.close(vs)
		h.clear("line")
	elseif verb == "go" then
		local at, id = string.match(rest, "^([^:]+):(.*)$")
		if at then
			line.close(vs)
			h.go(at, id)
		end
	end
end

return line
