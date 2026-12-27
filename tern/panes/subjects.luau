-- "Subjects": what goes on for months, such as marketing, and would get lost in the main chat. Each opens over the page as every thing
-- does: what runs now, what was decided, what belongs to it, and its talk.

local ui = tern.ui
local talk = require("./talk")
local words = require("./words")

local FIELD = "subject-new"

local subjects = { id = "subjects", label = "Subjects", title = "Subjects" }

function subjects.new()
	return { busy = {} }
end

function subjects.load(vs, h, done)
	h.as_owner("/owner/subjects", {}, function(answer, problem)
		if type(answer) == "table" and type(answer.subjects) == "table" then
			local ids = {}
			for i, s in answer.subjects do
				ids[i] = `{s.id} {s.sleeps}`
			end
			local shape = table.concat(ids, "\n")
			if vs.shape and vs.shape ~= shape then
				h.moved("subjects")
			end
			vs.data, vs.shape = answer, shape
		end
		done(problem)
	end)
end

local function find(vs, id: string): any?
	for _, s in if vs.data then vs.data.subjects else {} do
		if s.id == `subject:{id}` then
			return s
		end
	end
	return nil
end

function subjects.known(vs, id: string)
	local s = find(vs, id)
	return s and { title = s.name, line = if s.now[1] then s.now[1].text else "" }
end

--- In the sheet, above what was decided and said: what runs now, and what belongs to it.
function subjects.above(vs, h, id: string): { any }
	local s = find(vs, id)
	if not s then
		return {}
	end
	local nodes = {}
	if #s.now > 0 then
		local lines = {}
		for i, one in s.now do
			lines[i] = ui.node("col", { key = `n{i}`, gap = "none" }, words.nodes(words.plain(one.text, "strong"), if one.line then words.muted(one.line) else nil))
		end
		table.insert(lines, words.muted(`As of {words.when(s.nowAt)}`))
		table.insert(nodes, ui.node("col", { key = "now", gap = "sm" }, lines))
	end
	local held = {}
	for i, one in s.holds do
		if one.thing then
			-- What is gone from its own list has no card.
			table.insert(held, h.card(one.thing))
		else
			table.insert(held, ui.node("card", { key = `file{i}`, role = "huskyline.thing", min = { w = 1 }, actions = { click = `file={s.id}|{i}` } }, { ui.node("row", { key = "in", gap = "sm", align = "center" }, {
				ui.node("icon", { key = "sign", name = "file", tone = "muted" }),
				ui.node("text", { key = "title", spans = { ui.span(one.label, "strong") }, lines = 2, grow = 1, basis = 0 }),
			}) }))
		end
	end
	if #held > 0 then
		table.insert(nodes, h.fold(`held-{string.gsub(id, "[^%w]", "-")}`, `What belongs to it · {#held}`, { ui.node("col", { key = "list", gap = "sm" }, held) }))
	end
	return nodes
end

local function card(h, s): any
	local new = talk.new_in(h.sheets().talk, s.id)
	return ui.node("card", { key = `s-{string.gsub(s.id, "[^%w%-]", "-")}`, min = { w = 1 }, actions = { click = `thing={s.id}` } }, { ui.node("row", { key = "in", gap = "sm", align = "center" }, words.nodes(
		ui.node("col", { key = "text", gap = "none", grow = 1, basis = 0 }, {
			ui.node("text", { key = "name", spans = { ui.span(s.name, "strong") }, lines = 1 }),
			ui.node("text", { key = "line", spans = { ui.span(if s.now[1] then s.now[1].text elseif s.sleeps then `Quiet since {words.day(os.date("%Y-%m-%d", s.at // 1000) :: string)}` else "Nothing runs now", "muted") }, lines = 2 }),
		}),
		if new then ui.node("text", { key = "new", spans = { ui.span("●", "accent") }, title = "New", aria = "New" }) else nil
	)) })
end

function subjects.view(vs, h): { any }
	local awake, asleep = {}, {}
	for _, s in vs.data.subjects do
		table.insert(if s.sleeps then asleep else awake, card(h, s))
	end
	local nodes = { h.head("Subjects") }
	if #awake > 0 then
		table.insert(nodes, ui.node("col", { key = "awake", gap = "sm" }, awake))
	elseif #asleep == 0 then
		table.insert(nodes, words.muted("None yet. Marketing could be the first."))
	end
	if vs.making then
		table.insert(nodes, h.write(FIELD, { key = "new", verb = "add", placeholder = "Its name", title = "Make it", icon = "plus", lines = 1 }))
	else
		table.insert(nodes, ui.node("row", { key = "make" }, { h.raising("making", "on", nil, "New subject", { icon = "plus", variant = "quiet" }) }))
	end
	if #asleep > 0 then
		table.insert(nodes, h.fold("subjects-asleep", `Asleep · {#asleep}`, { ui.node("col", { key = "list", gap = "sm" }, asleep) }))
	end
	return { ui.node("col", { key = "page", gap = "lg", max = { w = "110ch" } }, nodes) }
end

function subjects.tap(vs, h, verb: string)
	if verb == "add" then
		h.post(FIELD, "/owner/subject-add", function(text)
			return { name = text }
		end, function(made)
			vs.making = nil
			h.stop_typing()
			h.reload("subjects", true)
			h.open_thing(made.id)
		end)
	end
end

function subjects.act(vs, h, act: string)
	if act == "making" then
		vs.making = true
		h.start_typing(FIELD, `page.new.row.field-{FIELD}`)
	end
end

--- A report is read where it lies, so it is always as it is now.
function subjects.file(vs, h, value: string)
	local id, at = string.match(value, "^subject:(.*)|(%d+)$")
	local s = id and find(vs, id)
	local one = s and s.holds[tonumber(at)]
	if one and one.file then
		h.sheet({ id = `file:{one.file}`, title = one.label, files = { { kind = "text", file = one.file, text = one.file } } })
	end
end

return subjects
