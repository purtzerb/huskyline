-- The talk of a thing, in the sheet it is open in: what they said about it and what the lead answered, in order. It stays there. What
-- the lead answered while they were elsewhere stands on Today until they open it.

local ui = tern.ui
local words = require("./words")

--- An open talk is read this often.
local LOOK_MS = 3_000
--- So many of it at first, and so many more with each tap.
local PAGE = 40
--- So many below what has a page of its own above its talk, so that this page is one swipe above what was said last.
local SHORT = 4
--- And at most, while it stays open.
local MOST = 400
--- What was said in the last days is found again on Work, so many of them.
local LATELY_MS, LATELY = 4 * 86_400_000, 12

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
		vs.read = true
		local now = table.concat(shape, "\n")
		if vs.shape ~= now then
			if vs.shape then
				h.moved()
			end
			vs.list, vs.shape = answer.talks, now
			h.render()
		end
		h.told()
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

--- What an answer leaves for them to do, in a few words. Nil when the lead did not say.
local function left(last): string?
	return if last.by ~= "lead" or not last.forYou then nil elseif last.forYou == "nothing" then "Nothing to do for you" elseif last.forYou == "answer" then "It asks you something" else "It needs you"
end

--- The newest answer they have not read, and what it leaves for them to do. `open` is read just now.
function talk.first(vs, open: string?): (any?, string?)
	for _, one in vs.list do
		if one.unread > 0 and one.id ~= open then
			return one, left(one.last)
		end
	end
	return nil
end

--- What the lead answered and they have not read, for Today: what it leaves for them to do comes first.
function talk.waiting(vs): { { id: string, title: string, line: string } }
	local list = {}
	for _, one in vs.list do
		if one.unread > 0 then
			local todo = if one.last.forYou ~= "nothing" then left(one.last) else nil
			local said = if one.last.by == "lead" then words.unmarked(one.last.text) else ""
			table.insert(list, { id = one.id, title = one.title, line = words.dots({ todo, said }, 2) })
		end
	end
	return list
end

--- On Work, folded: where they talked with the lead in the last days. What it was about may be gone from every page.
function talk.lately(vs, h): any?
	local lines = {}
	for _, one in vs.list do
		if one.unread == 0 and one.last.at > tern.now() - LATELY_MS and #lines < LATELY then
			table.insert(lines, ui.node("row", { key = `lately-{#lines + 1}`, role = "huskyline.judge", gap = "sm", align = "center", actions = { click = `thing={one.id}` } }, {
				ui.node("icon", { name = "message", tone = "muted" }),
				ui.node("col", { key = "text", gap = "none", grow = 1, basis = 0 }, { words.plain(one.title), words.muted(words.dots({ if one.last.by == "lead" then "The lead answered" elseif one.waits then "The lead has it" else "You wrote", words.when(one.last.at) }, 2)) }),
			}))
		end
	end
	return if #lines > 0 then h.fold("talk-lately", `Your talks · {#lines}`, { ui.node("col", { key = "list", gap = "sm" }, lines) }) else nil
end

--- The newest the lead said that was drawn is seen.
local function seen(vs, h)
	local data, newest = vs.data, 0
	for _, m in data.talk do
		if m.by == "lead" then
			newest = math.max(newest, m.at)
		end
	end
	if newest > data.seenAt and newest > (vs.seen or 0) and h.visible() and not vs.held then
		vs.seen = newest
		h.as_owner("/owner/talk-seen", { id = vs.id, at = newest }, function()
			talk.load(vs, h)
		end)
	end
end

--- They are at the pane. What was opened for them while they were away counts as read from here on.
function talk.here(vs, h)
	if vs.held then
		vs.held = nil
		if vs.data then
			seen(vs, h)
		end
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
				local before = words.kept(vs.data and vs.data.talk, answer.talk, MOST)
				vs.most += before
				answer.earlier -= before
				vs.data, vs.drawn = answer, shape
				vs.since = vs.since or answer.seenAt
				h.render()
				-- All they have not read is there at once.
				if vs.short and not last and answer.earlier > 0 and answer.talk[1].at > answer.seenAt then
					vs.most += PAGE
					read(vs, h)
				end
				-- Only as it opens, and below something to look at only for an answer they have not read. After that the end keeps itself in sight, for whoever is there.
				if now and not last and (not vs.below or (vs.again and answer.earlier > 0) or (now.by == "lead" and now.at > answer.seenAt)) then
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

--- `page`: it has a page of its own above it. "first" is the first time they open it, and shows that page; after that a long talk opens at
--- what is newest.
function talk.open(vs, h, id: string, page: string?)
	talk.close(vs)
	vs.id, vs.most, vs.turn, vs.short, vs.again = id, if page then SHORT else PAGE, {}, page ~= nil, page == "again"
	read(vs, h)
	follow(vs, h, vs.turn)
end

--- Nothing of it stays: what is private is gone with it.
function talk.close(vs)
	vs.id, vs.data, vs.drawn, vs.since, vs.seen, vs.problem, vs.turn, vs.held = nil, nil, nil, nil, nil, nil, nil, nil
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

--- Under the lead's last word: what it leaves for them, with the question itself where there is one.
local function for_them(data, h): any?
	local last = data.talk[#data.talk]
	local what = last and last.by == "lead" and last.forYou
	if not what then
		return nil
	elseif what == "nothing" or what == "answer" then
		return ui.node("row", { key = "for-you", gap = "sm", align = "center" }, {
			ui.node("icon", { name = if what == "nothing" then "check" else "message", tone = if what == "nothing" then "success" else "accent" }),
			if what == "nothing" then words.muted("Nothing to do for you.") else words.plain("Your answer goes in the field below.", "strong"),
		})
	end
	local card, open = h.card(what), h.is_open(what)
	return ui.node("col", { key = "for-you", gap = "sm" }, words.nodes(
		if card then words.plain(if open then "This needs you:" else "You have answered this:", "strong") else words.muted("What it asked you is no longer open."),
		card,
		if card and open then ui.node("row", { key = "do" }, { ui.button("Answer it", { key = "answer", icon = "arrow-right", variant = "primary", actions = { click = `page={what}` } }) }) else nil
	))
end

--- How it stands, what was decided, and all that was said. `above` is what the thing itself has to show in place of the first. With
--- `brief` something to look at stands over it: then it is nil as long as nothing was said.
function talk.view(vs, h, above: { any }?, brief: boolean?): any
	local data = vs.data
	if not data then
		return if vs.problem then words.plain(vs.problem, "error") elseif brief then nil else ui.node("shimmer", { key = "talk", text = "Opening…" })
	end
	local nodes = {}
	local stands = if data.stands ~= "" then data.stands elseif above or brief then "" else data.line
	if stands ~= "" then
		table.insert(nodes, words.muted(stands))
	end
	table.move(above or {}, 1, #(above or {}), #nodes + 1, nodes)
	-- What has a page of its own says there what was decided and what is open.
	table.insert(nodes, if vs.short then nil else decided(data, h))
	for i, text in if vs.short then {} else data.open do
		table.insert(nodes, ui.node("text", { key = `open{i}`, spans = { ui.span("Open: ", "muted strong"), ui.span(text, "muted") } }))
	end
	if data.earlier > 0 then
		table.insert(nodes, ui.node("row", { key = "earlier", justify = "center" }, { ui.button(`{data.earlier} earlier`, { key = "more", size = "sm", variant = "quiet", icon = "arrow-up", actions = { click = "sheet=earlier" } }) }))
	end
	local before
	for _, m in data.talk do
		local you = m.by == "owner"
		table.insert(nodes, ui.node("message", { key = `m-{m.id}`, side = if you then "end" else "start", author = if you then "You" else "Lead", time = words.when(m.at), continued = before == m.by, status = if not you and m.at > (vs.since or 0) then "New" else nil }, {
			if you then h.mine(m.text) else h.said(m.text),
		}))
		before = m.by
	end
	table.insert(nodes, for_them(data, h))
	local sent = vs.sent[vs.id]
	table.insert(nodes, h.posted(talk.field_of(vs.id), function(text)
		for i = #data.talk, math.max(1, #data.talk - 3), -1 do
			if data.talk[i].id == (sent and sent.message) or words.has(data.talk[i].text, text) then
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
	if brief and #nodes == 0 then
		return nil
	end
	return ui.node("col", { key = "talk", gap = "sm" }, nodes)
end

--- `more` is what the sheet adds: { off, about, tap }.
function talk.field(vs, h, more): any
	return h.write(talk.field_of(vs.id), { key = "say", verb = "talk", arg = "say", placeholder = "Say something about this", talk = true, along = true, off = more.off, about = more.about, tap = more.tap })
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
