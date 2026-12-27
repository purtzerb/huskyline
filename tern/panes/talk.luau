-- The talk of a thing, in the sheet it is open in: what they said about it and what the lead answered, in order. It stays there. What
-- the lead answered while they were elsewhere stands above every page until they open it.

local ui = tern.ui
local words = require("./words")

--- An open talk is read this often.
local LOOK_MS = 3_000
--- So many of it at first, and so many more with each tap.
local PAGE = 40
--- So many answers stand above a page, the rest in one line.
local NEWS = 2

local talk = {}

function talk.new()
	return { list = {}, sent = {} }
end

--- The name of the field in which they write about a thing. Tern reads a field's name from its key, where a colon ends it. What does
--- not fit in one is told apart by a number of its own, as two todos may differ in a comma alone.
function talk.field_of(id: string): string
	local plain = string.gsub(id, "[^%w%-_]", "-")
	return "about-" .. (if string.match(id, "^todo:") then string.sub(tern.sha256(id), 1, 16) else plain)
end

--- What is new in the talks of all things.
function talk.load(vs, h)
	h.as_owner("/owner/talk-list", {}, function(answer)
		if type(answer) ~= "table" or type(answer.talks) ~= "table" then
			return
		end
		local shape = {}
		for i, one in answer.talks do
			shape[i] = `{one.id} {one.unread} {one.last.at}`
		end
		local now = table.concat(shape, "\n")
		if vs.shape ~= now then
			if vs.shape then
				h.moved()
			end
			vs.list, vs.shape = answer.talks, now
			h.render()
		end
	end)
end

--- Whether the lead answered there since they looked.
function talk.new_in(vs, id: string): boolean
	for _, one in vs.list do
		if one.id == id then
			return one.unread > 0
		end
	end
	return false
end

--- Above the page: where the lead has answered. A tap opens it there.
function talk.news(vs, open: string?): { any }
	local nodes, more = {}, 0
	for _, one in vs.list do
		if one.unread == 0 or one.id == open then
			continue
		elseif #nodes == NEWS then
			more += 1
			continue
		end
		table.insert(nodes, ui.node("card", { key = `news-{#nodes + 1}`, role = "huskyline.thing", min = { w = 1 }, actions = { click = `thing={one.id}` } }, { ui.node("row", { key = "in", gap = "sm", align = "center" }, {
			ui.node("icon", { key = "sign", name = "message", tone = "accent" }),
			ui.node("col", { key = "text", gap = "none", grow = 1, basis = 0 }, {
				ui.node("text", { key = "title", spans = { ui.span(one.title, "strong") }, lines = 1 }),
				ui.node("text", { key = "line", spans = { ui.span(if one.last.text ~= "" and one.last.by == "lead" then one.last.text else "The lead answered", "muted") }, lines = 2 }),
			}),
		}) }))
	end
	if more > 0 then
		table.insert(nodes, words.muted(`{words.count(more, "more answer")}, there after these.`))
	end
	return nodes
end

--- The newest the lead said that was drawn is seen.
local function seen(vs, h)
	local data, newest = vs.data, 0
	for _, m in data.talk do
		if m.by == "lead" then
			newest = math.max(newest, m.at)
		end
	end
	if newest > data.seenAt and newest > (vs.seen or 0) and h.visible() then
		vs.seen = newest
		h.as_owner("/owner/talk-seen", { id = vs.id, at = newest }, function()
			talk.load(vs, h)
		end)
	end
end

local function read(vs, h)
	local id = vs.id
	h.as_owner("/owner/talk", { id = id, most = vs.most }, function(answer, problem)
		if vs.id ~= id then
			return
		end
		vs.problem = problem
		if type(answer) == "table" and type(answer.talk) == "table" then
			local shape = tern.json.encode(answer)
			if vs.drawn ~= shape then
				local last = vs.data and vs.data.talk[#vs.data.talk]
				local now = answer.talk[#answer.talk]
				vs.data, vs.drawn = answer, shape
				vs.since = vs.since or answer.seenAt
				h.render()
				-- To what is new, unless it is the same talk as before or they look at older ones.
				if now and (not last or last.id ~= now.id) then
					h.to_end()
				end
			end
			seen(vs, h)
		elseif problem then
			h.render()
		end
	end)
end

local function follow(vs, h, turn)
	tern.timer(LOOK_MS, function()
		if vs.turn == turn then
			if h.visible() then
				read(vs, h)
			end
			follow(vs, h, turn)
		end
	end)
end

function talk.open(vs, h, id: string)
	talk.close(vs)
	vs.id, vs.most, vs.turn = id, PAGE, {}
	read(vs, h)
	follow(vs, h, vs.turn)
end

--- Nothing of it stays: what is private is gone with it.
function talk.close(vs)
	vs.id, vs.data, vs.drawn, vs.since, vs.seen, vs.problem, vs.turn = nil, nil, nil, nil, nil, nil, nil
end

--- What it is called and how it stands, once that is known.
function talk.title(vs): string?
	return vs.data and vs.data.title
end

--- What was decided about it: the last in sight, the others in a fold.
local function decided(data, h): any?
	local lines = {}
	for i, d in data.decided do
		lines[i] = ui.node("row", { key = `d{i}`, gap = "sm", align = "start" }, {
			ui.node("icon", { name = "check", tone = "success" }),
			ui.node("col", { key = "text", gap = "none", grow = 1, basis = 0 }, { words.plain(d.text), words.muted(`“{d.words}”, {words.when(d.at)}`) }),
		})
	end
	if #lines == 0 then
		return nil
	end
	local last = table.remove(lines)
	return ui.node("col", { key = "decided", gap = "sm" }, words.nodes(last, if #lines > 0 then h.fold("talk-decided", `Decided before · {#lines}`, { ui.node("col", { key = "list", gap = "sm" }, lines) }) else nil))
end

--- How it stands, what was decided, and all that was said. `above` is what the thing itself has to show in place of the first.
function talk.view(vs, h, above: { any }?): any
	local data = vs.data
	if not data then
		return if vs.problem then words.plain(vs.problem, "error") else ui.node("shimmer", { key = "talk", text = "Opening…" })
	end
	local nodes = {}
	local stands = if data.stands ~= "" then data.stands elseif above then "" else data.line
	if stands ~= "" then
		table.insert(nodes, words.muted(stands))
	end
	table.move(above or {}, 1, #(above or {}), #nodes + 1, nodes)
	table.insert(nodes, decided(data, h))
	for i, text in data.open do
		table.insert(nodes, ui.node("text", { key = `open{i}`, spans = { ui.span("Open: ", "muted strong"), ui.span(text, "muted") } }))
	end
	if data.earlier > 0 then
		table.insert(nodes, ui.node("row", { key = "earlier", justify = "center" }, { ui.button(`{data.earlier} earlier`, { key = "more", size = "sm", variant = "quiet", icon = "arrow-up", actions = { click = "sheet=earlier" } }) }))
	end
	local before
	for _, m in data.talk do
		local you = m.by == "owner"
		table.insert(nodes, ui.node("message", { key = `m-{m.id}`, side = if you then "end" else "start", author = if you then "You" else "Lead", time = words.when(m.at), continued = before == m.by, status = if not you and m.at > (vs.since or 0) then "New" else nil }, {
			if you then words.plain(m.text) else h.said(m.text),
		}))
		before = m.by
	end
	local sent = vs.sent[vs.id]
	table.insert(nodes, h.posted(talk.field_of(vs.id), function(text)
		for i = #data.talk, math.max(1, #data.talk - 3), -1 do
			if data.talk[i].id == (sent and sent.message) or data.talk[i].text == text then
				return true
			end
		end
		return false
	end))
	if data.held then
		table.insert(nodes, words.muted("The lead chat is closed. It gets this as soon as it is open."))
	elseif data.waits then
		table.insert(nodes, ui.node("shimmer", { key = "waits", text = "The lead has it" }))
	end
	if vs.problem then
		table.insert(nodes, words.plain(`{vs.problem} This may be old.`, "warning"))
	end
	table.insert(nodes, ui.node("col", { key = "end" }, {}))
	return ui.node("col", { key = "talk", gap = "sm" }, nodes)
end

--- `more` is what the sheet adds: { off, about, tap }.
function talk.field(vs, h, more): any
	return h.write(talk.field_of(vs.id), { key = "say", verb = "talk", arg = "say", placeholder = "Say something about this", talk = true, off = more.off, about = more.about, tap = more.tap })
end

--- It decides nothing, so Return sends it too, unless the words came from a page.
function talk.tap(vs, h, arg: string)
	local id = vs.id
	if arg ~= "say" or not id then
		return
	end
	h.post(talk.field_of(id), "/owner/talk-say", function(text)
		local sent = vs.sent[id]
		-- The same words sent again, after no answer came, are the same message.
		if not sent or sent.over or sent.text ~= text then
			sent = { text = text, message = string.sub(h.new_word(), 1, 12) }
			vs.sent[id] = sent
		end
		return { id = id, message = sent.message, text = text }
	end, function()
		vs.sent[id].over = true
		if vs.id == id then
			read(vs, h)
		end
	end)
end

function talk.earlier(vs, h)
	vs.most += PAGE
	read(vs, h)
end

return talk
