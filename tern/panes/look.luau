-- "Look": what the lead and agents made for the owner to see. On Today what is new, at a request what belongs to it, and large on a
-- tap: a page beside the pane, which Tern brings to the phone too. A second tap closes it.

local ui = tern.ui
local words = require("./words")

local FIRST = 3
--- Tern takes no larger picture from a pane.
local MOST = 15 * 1024 * 1024
local KINDS = { png = "image/png", jpg = "image/jpeg", gif = "image/gif" }

local look = {}

function look.new()
	return { shows = {}, blobs = {} }
end

function look.load(vs, h, done)
	h.as_owner("/owner/shows", {}, function(answer, problem)
		if type(answer) == "table" and type(answer.shows) == "table" then
			local new = {}
			for i, show in answer.shows do
				new[i] = show.id
			end
			local shape = table.concat(new, " ")
			if vs.shape and vs.shape ~= shape then
				h.moved("today")
			end
			vs.shows, vs.shape = answer.shows, shape
		end
		done(problem)
	end)
end

--- A file of this Mac as a picture Tern can draw anywhere. It is read once.
local function blob(vs, h, path: string?): string?
	if not path then
		return nil
	end
	if vs.blobs[path] == nil then
		local ok, bytes = pcall(tern.fs.read, path, MOST)
		local kind = KINDS[string.match(path, "%.(%a+)$") or ""]
		vs.blobs[path] = if ok and kind then h.blob(bytes, kind) else false
	end
	return vs.blobs[path] or nil
end

local ICON = { picture = "image", film = "play", pdf = "file", page = "globe" }

local function what(show): string
	local first = show.files[1]
	if #show.files > 1 then
		return `{#show.files} to compare`
	elseif first.kind == "film" then
		return `Film, {if first.seconds >= 60 then `{math.floor(first.seconds / 60)} min {math.floor(first.seconds % 60)} s` else `{math.ceil(first.seconds)} s`}`
	end
	return if first.kind == "pdf" then "PDF" elseif first.kind == "page" then "A page" else "Picture"
end

--- One of them small: its still picture and what it is. The whole of it opens it.
function look.small(vs, h, show): any
	local still = if show.private then nil else blob(vs, h, show.files[1].still)
	return ui.node("card", { key = `look-{show.id}` }, { ui.node("row", { key = "in", gap = "md", align = "center", actions = { click = h.tap("show", show.id) } }, {
		ui.node("col", { key = "picture", max = { w = 0.35 } }, {
			if still then ui.node("image", { key = "still", blob = still, alt = show.title, max = { h = "7lines" } }) else ui.node("icon", { name = if show.private then "lock" else ICON[show.files[1].kind], tone = "muted" }),
		}),
		ui.node("col", { key = "text", gap = "xs", grow = 1, basis = 0 }, {
			words.plain(show.title, "strong"),
			words.muted(words.dots({ if show.private then "Private" else nil, what(show), show.project, words.when(show.at) }, 4)),
			ui.node("row", { key = "do" }, { ui.button(if vs.open == show.id then "Close" else "Look", { key = "open", size = "sm", variant = "primary", busy = vs.opening == show.id, actions = { click = h.tap("show", show.id) } }) }),
		}),
	}) })
end

--- What is new, on Today.
function look.card(vs, h): any?
	local new = {}
	for _, show in vs.shows do
		-- What is open stays until it is closed again: a card that goes under their finger could not be tapped a second time.
		if not show.seenAt or show.id == vs.open then
			table.insert(new, show)
		end
	end
	if #new == 0 then
		return nil
	end
	local nodes = { ui.rule("Look") }
	for i = 1, math.min(#new, FIRST) do
		table.insert(nodes, look.small(vs, h, new[i]))
	end
	if #new > FIRST then
		local more = {}
		for i = FIRST + 1, #new do
			table.insert(more, look.small(vs, h, new[i]))
		end
		table.insert(nodes, h.fold("look-more", `{#more} more`, { ui.node("col", { key = "list", gap = "sm" }, more) }))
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

function look.tap(vs, h, id: string)
	if vs.opening then
		return
	end
	vs.opening = id
	h.as_owner("/owner/show-open", { id = id, pane = h.pane() }, function(answer, problem)
		vs.opening = nil
		if problem then
			h.toast("error", problem)
		end
		vs.open = if answer and answer.open then id else nil
		look.load(vs, h, h.render)
		h.render()
	end)
end

return look
