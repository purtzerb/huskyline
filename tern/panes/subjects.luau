-- "Subjects": what goes on for months, such as marketing, and would get lost in the main chat. Each opens over the page as every thing
-- does: its blocks, each a line that opens with a tap (blocks.luau), and below them its talk.

local ui = tern.ui
local blocks = require("./blocks")
local talk = require("./talk")
local words = require("./words")

local FIELD = "subject-new"
--- The blocks of an open one are read this often. Their numbers are asked by the server's clock, whoever looks.
local LOOK_MS = 10_000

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
	return s and { title = s.name, line = s.line or "" }
end

local function read(vs, h)
	local page = vs.page
	h.as_owner("/owner/subject", { id = page.id }, function(answer, problem)
		if vs.page ~= page then
			return
		end
		page.problem = problem
		if type(answer) == "table" and type(answer.blocks) == "table" then
			local shape = tern.json.encode(answer)
			if page.shape ~= shape then
				page.sentence, page.blocks, page.shape = answer.sentence, answer.blocks, shape
				h.render()
			end
		elseif problem then
			h.render()
		end
	end)
end

--- As long as it is open, also under a picture or a page of its own.
local function follow(vs, h, page)
	tern.timer(LOOK_MS, function()
		if vs.page ~= page then
			return
		elseif not h.is_opened(page.id) then
			vs.page = nil
			return
		elseif h.visible() then
			read(vs, h)
		end
		follow(vs, h, page)
	end)
end

--- It opens with all the rest folded. Gives whether this is the first time: then they see its page, and after that what was said last.
function subjects.opened(vs, h, id: string): string
	vs.page = { id = `subject:{id}`, open = {} }
	read(vs, h)
	follow(vs, h, vs.page)
	local ok, known = pcall(tern.kv.get, "subjects-seen")
	local seen = if ok and type(known) == "table" then known else {}
	if seen[id] then
		return "again"
	end
	seen[id] = true
	pcall(tern.kv.set, "subjects-seen", seen)
	return "first"
end

--- In the sheet, above what was said.
function subjects.above(vs, h): { any }
	local page = vs.page
	if not page then
		return {}
	elseif not page.blocks then
		return { if page.problem then words.plain(page.problem, "error") else ui.node("shimmer", { key = "blocks", text = "Opening…" }) }
	end
	return words.nodes(blocks.draw(h, page), if page.problem then words.plain(`{page.problem} This may be old.`, "warning") else nil)
end

--- A tap in a block: it opens or folds, or shows what is in it over the page.
function subjects.block(vs, h, value: string)
	local verb, id, at = string.match(value, "^(%a+)|([^|]+)|?(%d*)$")
	local page, b = vs.page, nil
	for _, one in if page and page.blocks then page.blocks else {} do
		if one.id == id then
			b = one
		end
	end
	if not page or not (b or id == blocks.REST) then
		return
	elseif verb == "page" or (verb == "toggle" and b and b.kind == "page" and h.phone()) then
		-- On a phone at once over the pane: in its place the first tap would only wake it, as a finger there may mean to scroll by.
		h.sheet({ id = `page:{b.url}`, title = b.title, files = { { kind = "page", url = b.url } } })
	elseif verb == "toggle" then
		h.sheets().near = nil
		page.open[id] = if page.open[id] then nil else true
	elseif verb == "more" then
		page.open[id] = "all"
	elseif b.items and b.items[tonumber(at)] then
		local one = b.items[tonumber(at)]
		if verb == "file" and one.file then
			-- A report is read where it lies, so it is always as it is now.
			h.sheet({ id = `file:{one.file}`, title = one.label, files = { { kind = "text", file = one.file, text = one.file } } })
		elseif verb == "show" and one.files then
			h.sheet({ id = one.thing, title = one.title, files = one.files, look = "/ideas/look", open = "/ideas/open" })
		elseif verb == "show" then
			h.open_thing(one.thing)
		end
	end
end

local function card(h, s): any
	local new = talk.new_in(h.sheets().talk, s.id)
	return ui.node("card", { key = `s-{string.gsub(s.id, "[^%w%-]", "-")}`, min = { w = 1 }, actions = { click = `thing={s.id}` } }, { ui.node("row", { key = "in", gap = "sm", align = "center" }, words.nodes(
		ui.node("col", { key = "text", gap = "none", grow = 1, basis = 0 }, {
			ui.node("text", { key = "name", spans = { ui.span(s.name, "strong") }, lines = 1 }),
			ui.node("text", { key = "line", spans = { ui.span(if s.line then s.line elseif s.sleeps then `Quiet since {words.day(os.date("%Y-%m-%d", s.at // 1000) :: string)}` else "Nothing runs now", "muted") }, lines = 2 }),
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

return subjects
