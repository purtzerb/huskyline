-- The one place where a thing opens: over the page, and closing leads back to where they were. It shows pictures, films, sound, PDFs,
-- models, texts and pages, several of one thing to swipe through, and below them its talk (talk.luau). A thing with nothing to look at
-- is its talk alone.

local ui = tern.ui
local talk = require("./talk")
local things = require("./thing")
local words = require("./words")

--- Tern takes no larger picture from a pane.
local MOST = 15 * 1024 * 1024
local MOST_TEXT = 1024 * 1024
--- So many pictures and texts stay read; the oldest goes first.
local KEPT = { blobs = 60, texts = 4 }
--- What is chosen on a page is asked for this often while it is open.
local OFFER_MS = 700
--- And right after it has changed nothing is sent: their finger may have been on its way for what stood there before.
local JUST_MS = 700
local KINDS = { png = "image/png", jpg = "image/jpeg", jpeg = "image/jpeg", gif = "image/gif", webp = "image/webp", svg = "image/svg+xml" }
--- What Tern draws from the file itself. A page needs its address on this Mac's server, and so does a PDF: Tern 1.0.1 draws none in a
--- `media`, whatever its documents say.
local BY_FILE = { film = true, sound = true, model = true, picture = true }
--- What the page beside the pane can show too.
local BROWSER = { film = true }

local sheet = {}

export type File = { kind: string, file: string?, blob: string?, large: string?, light: string?, still: string?, text: string?, label: string?, width: number?, height: number? }
export type Thing = { id: string, title: string, files: { File }, at: number?, private: boolean?, look: string?, open: string?, page: string?, above: (() -> { any })?, foot: (() -> any)?, seen: (() -> ())? }

function sheet.new()
	return { blobs = {}, texts = {}, order = { blobs = {}, texts = {} }, talk = talk.new(), before = {} }
end

local function keep(vs, kind: string, path: string, what: any)
	local order = vs.order[kind]
	vs[kind][path] = what
	table.insert(order, path)
	if #order > KEPT[kind] then
		vs[kind][table.remove(order, 1)] = nil
	end
end

--- A picture of this Mac as Tern can draw it anywhere. It is read once.
function sheet.picture(vs, h, path: string?): string?
	if not path then
		return nil
	end
	if vs.blobs[path] == nil then
		local ok, bytes = pcall(tern.fs.read, path, MOST)
		local kind = KINDS[string.lower(string.match(path, "%.(%a+)$") or "")]
		keep(vs, "blobs", path, if ok and bytes and kind then h.blob(bytes, kind) else false)
	end
	return vs.blobs[path] or nil
end

local function field_of(thing: Thing): string
	return talk.field_of(thing.id)
end

local function just(vs): boolean
	return vs.offered_at ~= nil and tern.now() - vs.offered_at < JUST_MS
end

--- What is chosen on the page that is open comes into the field, as long as they have written nothing of their own there. It is the
--- page's until they send it.
local function follow(vs, h, thing: Thing)
	if vs.thing ~= thing then
		return
	end
	local name = field_of(thing)
	local function again()
		tern.timer(OFFER_MS, function()
			follow(vs, h, thing)
		end)
	end
	if thing.files[vs.at].kind ~= "page" or not h.visible() then
		again()
		return
	end
	h.as_owner("/owner/show-offer", { id = string.match(thing.id, ":(.*)$") }, function(answer)
		if vs.thing ~= thing then
			return
		end
		local text, mine = answer and answer.text, h.typed(name)
		if text and text ~= (vs.offered or "") and (mine == "" or mine == vs.offered) then
			vs.offered, vs.offered_at = if text ~= "" then text else nil, tern.now()
			h.clear(name)
			if text ~= "" then
				h.type(name, text)
			end
			h.render()
			tern.timer(JUST_MS, h.render)
		end
		again()
	end)
end

--- `thing.look` is the address that hears of it and says where its pages are, `thing.open` the one that opens the browser, and
--- `thing.page` what leads to where all else about it stands. `thing.above` draws what stands over its talk,
--- `thing.foot` what stands over the field.
function sheet.open(vs, h, thing: Thing)
	vs.thing, vs.at, vs.base, vs.problem, vs.opening = thing, math.clamp(thing.at or 1, 1, math.max(1, #thing.files)), nil, nil, nil
	vs.offered, vs.offered_at = nil, nil
	talk.close(vs.talk)
	if things.of(thing.id) then
		talk.open(vs.talk, h, thing.id)
	end
	if thing.look then
		h.as_owner(thing.look, { id = string.match(thing.id, ":(.*)$") }, function(answer, problem)
			if vs.thing == thing then
				vs.base, vs.problem = answer and answer.at, problem
				if vs.base then
					follow(vs, h, thing)
				end
				h.render()
			end
			if answer and thing.seen then
				thing.seen()
			end
		end)
	end
end

function sheet.close(vs, h)
	local thing = vs.thing
	-- Words of a page they did not send are no draft of theirs.
	if thing and vs.offered and h.typed(field_of(thing)) == vs.offered then
		h.clear(field_of(thing))
	end
	vs.thing, vs.offered = nil, nil
	talk.close(vs.talk)
end

local function text_of(vs, file: File): string?
	if not file.file then
		return file.text
	end
	local path = file.text or file.file
	if vs.texts[path] == nil then
		local ok, text = pcall(tern.fs.read, path, MOST_TEXT)
		keep(vs, "texts", path, if ok and text then (if type(text) == "buffer" then buffer.tostring(text) else text) else false)
	end
	return vs.texts[path] or nil
end

--- How high a film stands: Tern gives it the whole width.
local function shape(file: File): string
	local w, h = file.width or 16, file.height or 9
	return if w > h * 1.2 then "huskyline.film.wide" elseif h > w * 1.2 then "huskyline.film.tall" else "huskyline.film.square"
end

local function drawn(vs, h, thing: Thing, at: number): any
	local file = thing.files[at]
	if file.kind == "picture" and (file.blob or file.still) and not thing.private then
		-- Those beside it are drawn too, unseen: so they are there before the finger is.
		local nodes = {}
		for i = math.max(1, at - 1), math.min(#thing.files, at + 1) do
			local one = thing.files[i]
			local blob = one.blob or (if one.kind == "picture" then sheet.picture(vs, h, one.large or one.still) else nil)
			if blob then
				table.insert(nodes, ui.node("image", { key = `p{i}`, blob = blob, alt = one.label or thing.title, hidden = i ~= at, max = if h.wide then { h = "44lines" } else nil }))
			end
		end
		return ui.node("col", { key = "pictures" }, nodes)
	elseif file.kind == "text" then
		local text = text_of(vs, file)
		return if text then ui.node("md", { key = "text", role = "huskyline.sheet.text", text = text }) else words.plain("This text cannot be read any more.", "error")
	elseif file.kind == "page" or file.kind == "pdf" then
		-- All of it between the title and the field, as what is chosen in a page is sent at its foot.
		return if vs.base then ui.node("web", { key = `web{at}`, role = "huskyline.sheet.web", url = if file.kind == "page" then `{vs.base}/{at}/page` else `{vs.base}/{at}`, title = file.label or thing.title, h = if #thing.files > 1 then "49vh" else "55vh" }) else ui.node("shimmer", { key = "opening", text = "Opening…" })
	elseif BY_FILE[file.kind] and file.file then
		return ui.node("media", { key = `m{at}`, role = if file.kind == "film" then shape(file) elseif file.kind == "sound" then "huskyline.sound" else "huskyline.film.tall", path = file.light or file.file })
	end
	return words.plain("This cannot be shown here.", "error")
end

--- `under` lies behind all of it while they write, see `page_under` in shell.luau.
function sheet.draw(vs, h, under): any
	local thing: Thing, at = vs.thing, vs.at
	local file, many = thing.files[at], #thing.files > 1
	local name = field_of(thing)
	-- Pictures of the main chat are talked about there.
	local talks = things.of(thing.id) ~= nil
	return ui.node("overlay", {
		key = "sheet", role = "huskyline.sheet", size = "full", modal = true, head = { ui.span(if thing.title ~= "" then thing.title else talk.title(vs.talk) or "") }, ["end"] = "layer.sheet.close", foot = "layer.sheet.foot", actions = { outside = "sheet=close" },
	}, words.nodes(
		ui.button("Close", { key = "close", icon = "x", actions = { click = "sheet=close" } }),
		ui.node("col", { key = "body", role = "huskyline.sheet.body", gap = "md" }, words.nodes(
			under,
			if file then ui.node("col", { key = "shown", gap = "sm", actions = if many then { swipe = { left = "sheet=next", right = "sheet=before" } } else nil }, words.nodes(
				drawn(vs, h, thing, at),
				if file.label then words.muted(file.label) else nil,
				-- Tern leaves the finger with the sheet until the page was tapped.
				if file.kind == "page" or file.kind == "pdf" then words.muted(`Tap it once, then {if file.kind == "pdf" then "scroll" else "use it"}.`) else nil
			)) else nil,
			if vs.problem then words.plain(vs.problem, "error") else nil,
			if file and thing.open and BROWSER[file.kind] then ui.node("row", { key = "else" }, { ui.button("Open in the browser", { key = "beside", size = "sm", variant = "quiet", icon = "open", busy = vs.opening, actions = { click = h.tap("sheet", "beside") } }) }) else nil,
			if thing.page then ui.node("row", { key = "page" }, { ui.button(thing.page, { key = "go", size = "sm", variant = if thing.page == "Answer it" then "primary" else "quiet", icon = "arrow-right", actions = { click = `page={thing.id}` } }) }) else nil,
			if talks then talk.view(vs.talk, h, thing.above and thing.above()) else nil
		)),
		ui.node("col", { key = "foot", gap = "sm", grow = 1, basis = 0 }, words.nodes(
			if many then ui.node("row", { key = "step", gap = "sm", align = "center", justify = "between" }, {
				ui.button("", { key = "before", icon = "arrow-left", title = "The one before", aria = "The one before", disabled = at == 1, actions = { click = "sheet=before" } }),
				words.muted(`{at} of {#thing.files}`),
				ui.button("", { key = "next", icon = "arrow-right", title = "The next one", aria = "The next one", disabled = at == #thing.files, actions = { click = "sheet=next" } }),
			}) else nil,
			if thing.foot then thing.foot() else nil,
			-- What a page put in the field goes only with a tap: a program can press keys.
			if talks then talk.field(vs.talk, h, {
				tap = string.match(thing.id, "^show:") ~= nil, off = just(vs),
				about = if vs.offered and h.typed(name) == vs.offered then { label = "Chosen on the page. Change it or send it.", act = "sheet=none" } else nil,
			}) else nil
		))
	))
end

function sheet.act(vs, h, arg: string)
	if not vs.thing then
		return
	elseif arg == "close" then
		h.stop_typing()
		sheet.close(vs, h)
		-- What was opened from inside another thing leads back there.
		local before = table.remove(vs.before)
		if before then
			sheet.open(vs, h, before)
		end
	elseif arg == "earlier" then
		talk.earlier(vs.talk, h)
	elseif arg == "none" then
		h.clear(field_of(vs.thing))
	elseif (arg == "next" or arg == "before") and #vs.thing.files > 0 then
		vs.at = math.clamp(vs.at + (if arg == "next" then 1 else -1), 1, #vs.thing.files)
	end
end

function sheet.tap(vs, h, arg: string)
	local thing: Thing? = vs.thing
	if not thing then
		return
	end
	local id = string.match(thing.id, ":(.*)$")
	if arg == "beside" and thing.open and not vs.opening then
		vs.opening = true
		h.as_owner(thing.open, { id = id, pane = h.pane() }, function(_, problem)
			vs.opening = nil
			if problem then
				h.toast("error", problem)
			elseif vs.thing == thing then
				sheet.close(vs, h)
			end
			h.render()
		end)
	end
end

--- They send what stands in the field.
function sheet.say(vs, h, arg: string)
	if vs.thing and not just(vs) then
		vs.offered = nil
		talk.tap(vs.talk, h, arg)
	end
end

--- Keys leaf through it and close it; nothing beneath hears them.
function sheet.key(vs, h, name: string)
	if name == "escape" then
		sheet.act(vs, h, "close")
	elseif name == "right" or name == "left" then
		sheet.act(vs, h, if name == "right" then "next" else "before")
	end
end

return sheet
