-- What goes along with words: the + beside a field, the pictures and files chosen for it, and how they stand in a talk afterwards.
-- The server keeps what was chosen (src/along.mjs); this asks for it as long as the field is drawn.

local ui = tern.ui
local words = require("./words")

--- The server answers at the latest after this, or as soon as something was chosen.
local STAYS_MS = 20_000
local WAIT_MS = 35_000
local GAP_MS = 150
local AGAIN_MS = 5_000

local along = {}

export type One = { id: string, file: string, name: string, kind: string? }

--- What is chosen for a field stands here by its name: { draft, plus, rev, drawn }. `drawn` is the drawing it was last part of.
function along.new()
	return {}
end

--- What a field does not keep goes at once to the page it is on.
local function take(h, name: string, one)
	local ids = tern.json.array({})
	for i, picture in one.draft do
		ids[i] = picture.id
	end
	one.taking = true
	h.as_owner("/along/take", { field = name, ids = ids }, function(answer, problem)
		one.taking = nil
		if type(answer) == "table" and type(answer.files) == "table" and one.taken then
			one.draft = {}
			one.taken(answer.files)
		elseif problem then
			h.toast("error", problem)
		end
		h.render()
	end)
end

local function follow(s, h, name: string, one)
	local mine = {}
	one.following = mine
	h.as_owner("/along/look", { field = name, pane = h.pane(), have = one.rev, wait = if one.rev then STAYS_MS else 0 }, function(answer, problem)
		if one.following ~= mine then
			return
		end
		local good = not problem and type(answer) == "table" and type(answer.draft) == "table"
		if good and answer.rev ~= one.rev then
			-- What stands under it moves, and a finger may be on its way.
			if #answer.draft ~= #one.draft then
				h.moved()
			end
			one.draft, one.plus, one.rev = answer.draft, answer.plus, answer.rev
			if one.taken and #one.draft > 0 and not one.taking then
				take(h, name, one)
			end
			h.render()
		end
		tern.timer(if good then GAP_MS else AGAIN_MS, function()
			if one.following ~= mine then
				return
			end
			one.following = nil
			if s.closed then
				return
			elseif one.drawn ~= s.drawn_at then
				if s.along[name] == one then
					s.along[name] = nil
				end
			elseif h.visible() then
				follow(s, h, name, one)
			end
		end)
	end, WAIT_MS)
end

--- What is chosen for this field, which is being drawn. `taken` gets the files at once, for a field that keeps none.
function along.of(s, h, name: string, taken: (({ string }) -> ())?): any
	local one = s.along[name] or { draft = {} }
	one.taken = taken
	s.along[name], one.drawn = one, s.drawn_at
	if not one.following and h.visible() then
		follow(s, h, name, one)
	end
	return one
end

--- Where they lie.
function along.files(s, name: string): { string }
	local files = {}
	for i, picture in if s.along[name] then s.along[name].draft else {} do
		files[i] = picture.file
	end
	return files
end

--- For a tap that sends: { field, ids }, or nil when nothing goes along.
function along.going(s, name: string): any?
	local one = s.along[name]
	if not one or #one.draft == 0 then
		return nil
	end
	local ids = tern.json.array({})
	for i, picture in one.draft do
		ids[i] = picture.id
	end
	return { field = name, ids = ids }
end

--- On the phone the + is a page as small as a button: only a page can bring up the phone's own camera, photos and files. The first tap
--- gives it the keyboard, so that Tern leaves it alone while they look for a photo, and it shows its three ways; the next one takes
--- one of them. `pane.css` shows the + for the screen it is on.
function along.plus(page: any?, busy: boolean?, click: string): any
	return ui.node("row", { key = "add", role = if page and page.open then "huskyline.ways.open" else "huskyline.add", gap = "none", align = "end" }, words.nodes(
		if page then ui.node("web", { key = "phone", role = "huskyline.plus.phone", hidden = true, url = page.at, title = "Add photos and files", w = if page.open then 230 else 44, h = if page.open then 150 else 44 }) else nil,
		ui.button("", { key = "plus", role = "huskyline.plus", icon = "plus", variant = "quiet", title = "Add photos and files", aria = "Add photos and files", busy = busy, actions = { click = click } })
	))
end

--- What will go along: small pictures, each with a way to leave it out.
function along.chosen(h, draft: { One }, busy: { [string]: any }, leave: (string) -> string): any?
	if #draft == 0 then
		return nil
	end
	local nodes = {}
	for i, picture in draft do
		local still = if picture.kind == "picture" then h.picture(picture.file) else nil
		nodes[i] = ui.node("row", { key = picture.id, gap = "none", align = "start" }, {
			if still then ui.node("image", { key = "still", blob = still, alt = picture.name, max = { h = "4lines" } }) else ui.node("attachment", { key = "file", name = picture.name }),
			ui.button("", { key = "away", role = "huskyline.leave", icon = "x", size = "sm", variant = "quiet", title = "Leave it out", aria = `Leave out {picture.name}`, busy = busy[picture.id], actions = { click = leave(picture.id) } }),
		})
	end
	return ui.node("row", { key = "draft", gap = "sm", wrap = true }, nodes)
end

--- What went along with words, below them. A tap opens a picture over the page, all of them to swipe through.
function along.sent(h, files: { string }): any?
	if #files == 0 then
		return nil
	end
	local nodes, all = {}, table.concat(files, "|")
	for i, path in files do
		local still = h.picture(path)
		local open = { click = `sentfile={i}|{all}` }
		nodes[i] = if still then ui.node("image", { key = `p{i}`, blob = still, alt = "Picture", max = { h = if #files == 1 then "16lines" else "8lines" }, actions = open })
			else ui.node("col", { key = `f{i}`, actions = open }, { ui.node("attachment", { key = "file", name = along.name(path) }) })
	end
	return ui.node("row", { key = "sent", gap = "sm", wrap = true }, nodes)
end

--- What it was called, without the number it is kept under.
function along.name(path: string): string
	local name = string.match(path, "([^/]*)$") or path
	return string.match(name, "^%x+%-(.+)$") or name
end

local KINDS = { png = "picture", jpg = "picture", jpeg = "picture", webp = "picture", gif = "picture", mp4 = "film", mov = "film", m4v = "film", webm = "film", pdf = "pdf", mp3 = "sound", m4a = "sound", wav = "sound", md = "text", txt = "text", csv = "text", json = "text", log = "text" }

function along.open(h, value: string)
	local files = string.split(value, "|")
	local at = tonumber(table.remove(files, 1)) or 1
	local path = files[at]
	local kind = path and KINDS[string.lower(string.match(path, "%.(%w+)$") or "")]
	if not kind then
		h.toast("info", "The lead has this file. It cannot be shown here.")
		return
	elseif kind ~= "picture" then
		h.sheet({ id = `sent:{path}`, title = along.name(path), files = { { kind = kind, file = path } }, look = if kind == "pdf" then "/along/open" else nil })
		return
	end
	local pictures, start = {}, 1
	for i, one in files do
		if KINDS[string.lower(string.match(one, "%.(%w+)$") or "")] == "picture" then
			table.insert(pictures, { kind = "picture", still = one })
			start = if i == at then #pictures else start
		end
	end
	h.sheet({ id = `sent:{path}`, title = "Pictures", files = pictures, at = start })
end

function along.tap(s, h, arg: string)
	local verb, name, id = string.match(arg, "^(%a+):([%w%-_]+):?(.*)$")
	local one = name and s.along[name]
	if not one then
		return
	end
	local where = if verb == "pick" then "/along/pick" else "/along/leave"
	h.as_owner(where, { field = name, pane = h.pane(), id = id }, function(_, problem)
		if problem then
			h.toast("error", problem)
			h.render()
		end
	end)
end

local function names_picture(text: string): boolean
	local low = string.lower(text)
	for ending, kind in KINDS do
		if kind == "picture" and string.find(low, `[~/][^\n]*%.{ending}`) then
			return true
		end
	end
	return false
end

--- Files of this Mac that are dropped on the page or pasted come as their paths. They go along like those of the phone. `body` says for
--- which field; what is no file stays words. An empty text is a picture on the clipboard.
function along.paste(h, where: string, field: string, text: string, body: any): boolean
	local files = text == "" or string.match(text, "^%s*['\"]?[~/]") ~= nil
	if #text > 8000 or not (files or names_picture(text)) then
		return false
	end
	-- Words stand there at once, also when a picture that they name goes along.
	if not files then
		h.insert(field, text)
	end
	body.text = text
	h.as_owner(where, body, function(answer, problem)
		if problem then
			h.toast("error", problem)
		end
		if files and text ~= "" and (problem or answer.added == 0 or answer.words) then
			h.insert(field, text)
		end
		h.render()
	end, 60_000)
	return true
end

--- The field they write in, or the one that files dropped beside it belong to: the only one there is, else that of the open talk. The
--- second answer says that there are several.
function along.field(s, focus: string?): (string?, boolean?)
	if focus then
		return if s.along[focus] and s.along[focus].drawn == s.drawn_at then focus else nil
	end
	local all, talks = {}, {}
	for name, one in s.along do
		if one.drawn == s.drawn_at then
			table.insert(all, name)
			if s.writers[name] and s.writers[name].talk then
				table.insert(talks, name)
			end
		end
	end
	return if #all == 1 then all[1] elseif #talks == 1 then talks[1] else nil, #all > 1
end

return along
