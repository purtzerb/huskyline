-- The one place to write in, wherever something is said: a field that grows, a round button to send it, what it is about above it.
-- What was typed is never lost: it is a draft until it is sent, and comes back when it could not be.

local along = require("./along")
local field = require("./field")
local ui = tern.ui
local words = require("./words")

local LINES = 6
--- Drafts are written down this long after the last key.
local REST_MS = 700
--- As long as somebody can take to send it again by hand.
local OLD_MS = 7 * 24 * 60 * 60 * 1000

local compose = {}

export type Post = { text: string, about: any?, along: { along.One }, at: number, failed: string?, sent: boolean?, again: () -> () }

local function kept(): { [string]: any }
	local ok, value = pcall(tern.kv.get, "drafts")
	return if ok and type(value) == "table" then value else {}
end

--- What looks for something is no draft.
local function is_draft(name: string): boolean
	return name ~= "line" and string.sub(name, 1, 4) ~= "find"
end

--- The drafts of a pane that was closed, or of before a restart. What this pane knows itself is newer.
function compose.load(s)
	for name, one in kept() do
		if not s.fields[name] and type(one) == "table" and type(one.text) == "string" and os.time() * 1000 - (one.at or 0) < OLD_MS then
			s.fields[name] = field.new(one.text)
		end
	end
end

--- Something in a field changed. Another pane may have drafts of its own, so only those of this one are touched.
function compose.changed(s, name: string)
	if not is_draft(name) then
		return
	end
	s.dirty[name] = true
	if not s.writing then
		s.writing = true
		tern.timer(REST_MS, function()
			compose.write(s)
		end)
	end
end

function compose.write(s)
	s.writing = false
	if next(s.dirty) == nil then
		return
	end
	local all = kept()
	for name in s.dirty do
		local post, f = s.posts[name], s.fields[name]
		-- On its way it is still theirs: a restart in between brings it back into the field.
		local text = if f and f.text ~= "" then f.text elseif post and not post.sent and post.text ~= words.ONLY then post.text else ""
		-- What was put in the field for them is none of theirs until they change it.
		all[name] = if text ~= "" and text ~= s.filled[name] then { text = text, at = os.time() * 1000 } else nil
	end
	s.dirty = {}
	pcall(tern.kv.set, "drafts", all)
end

--- `opts`: `verb` and `arg` of the tap that sends it, `placeholder`, `title`, `about` = { label, act }, `busy`, `off` (why it cannot be
--- sent), `lines`, `first` (what stands before the field), `ready` (it can be sent without words), `key` of the row, `icon` of its button, `talk` (it belongs to a talk, whose end stays in sight), `along` (pictures and files can go with it), and `tap` when only a tap may send it,
--- as for all that decides something: a program can press keys, but it cannot tap.
function compose.draw(s, h, name: string, opts): any
	s.writers[name] = opts
	local post: Post? = s.posts[name]
	local going = if opts.along and not opts.readonly then along.of(s, h, name) else nil
	local typed = h.typed(name) ~= "" or opts.ready == true or (going ~= nil and #going.draft > 0)
	-- While they write it takes every tap: one right after the last letter can be here before the button was drawn anew, and a button that
	-- is off would swallow it. With nothing written the tap does nothing.
	local ready = typed or s.focus == name
	local waits = opts.busy or (post ~= nil and not post.failed and not post.sent)
	return ui.node("col", { key = opts.key or "write", role = "huskyline.write", gap = "xs" }, words.nodes(
		if opts.about then ui.node("row", { key = "about", role = "huskyline.about", gap = "sm", align = "center", justify = "between" }, {
			ui.node("text", { key = "what", spans = { ui.span(opts.about.label, "accent") }, lines = 1, grow = 1, basis = 0 }),
			ui.button("", { key = "none", icon = "x", size = "sm", variant = "quiet", title = "About all of it", actions = { click = opts.about.act } }),
		}) else nil,
		if post and not opts.talk and not post.sent then ui.node("shimmer", { key = "sending", text = "Sending…" }) else nil,
		if s.unsent[name] and not post then ui.node("row", { key = "unsent", gap = "sm", align = "center", justify = "between" }, {
			ui.node("text", { key = "why", spans = { ui.span(`Not sent. {s.unsent[name]}`, "warning") }, grow = 1, basis = 0 }),
			ui.button("Try again", { key = "again", size = "sm", icon = "repeat", disabled = not typed, actions = { click = h.tap(opts.verb, opts.arg) } }),
		}) else nil,
		if going then along.chosen(h, going.draft, {}, function(id)
			return h.tap("along", `leave:{name}:{id}`)
		end) else nil,
		ui.node("row", { key = "row", gap = "sm", align = "end" }, words.nodes(
			if going then along.plus(going.plus, false, h.tap("along", `pick:{name}`)) else opts.first,
			h.field(name, { placeholder = opts.placeholder, aria = opts.aria, readonly = opts.readonly, grow = 1, lines = opts.lines or LINES, below = opts.below, up = 2, role = "huskyline.say" }),
			ui.button("", {
				key = "send", role = if typed or not ready then "huskyline.send" else "huskyline.send.empty", icon = opts.icon or "send", title = opts.title or "Send", aria = opts.title or "Send", variant = "primary",
				busy = waits, disabled = not ready or waits or opts.off or false, actions = { click = h.tap(opts.verb, opts.arg) },
			})
		))
	))
end

--- What is on its way from a talk, or could not be sent, to stand at its end. `there(text)` says whether the talk has it by now.
function compose.bubble(s, h, name: string, there: (string) -> boolean): any?
	local post: Post? = s.posts[name]
	if post and post.sent and there(post.text) then
		s.posts[name] = nil
		post = nil
	end
	if not post then
		return nil
	end
	local files = {}
	for i, one in post.along do
		files[i] = one.file
	end
	return ui.node("col", { key = `post-{name}`, gap = "xs" }, words.nodes(
		ui.node("message", { key = "text", side = "end", author = "You", pending = not post.failed and not post.sent, status = if post.failed then "Not sent" elseif post.sent then nil else "Sending…" }, words.nodes(
			if post.about then words.muted(`About: {post.about}`) else nil,
			along.sent(h, files),
			if post.text ~= words.ONLY then words.plain(post.text) else nil
		)),
		if post.failed then ui.node("row", { key = "do", gap = "sm", align = "center", justify = "end", wrap = true }, {
			ui.node("text", { key = "why", spans = { ui.span(post.failed, "warning") } }),
			ui.button("Edit", { key = "edit", size = "sm", variant = "quiet", actions = { click = `unsend={name}` } }),
			ui.button("Try again", { key = "again", size = "sm", icon = "repeat", actions = { click = h.tap("resend", name) } }),
		}) else nil
	))
end

--- Puts what was not sent back where it was typed, before what they typed since.
function compose.back(s, h, name: string)
	local post: Post? = s.posts[name]
	if post then
		s.posts[name] = nil
		local since = s.fields[name] and s.fields[name].text or ""
		local text = if post.text == words.ONLY then "" else post.text
		s.fields[name] = field.new(if words.trim(since) ~= "" then `{text}\n{since}` else text)
		compose.changed(s, name)
	end
end

--- Sends what stands in a field. It leaves the field at once and the keyboard stays, so that they can go on typing. `send(text, done, going)`
--- does it, with what goes along, and calls `done(problem, gone)`; `after` runs when it arrived.
function compose.post(s, h, name: string, about: string?, send: (string, (string?, boolean?, any) -> (), any?) -> (), after: ((any) -> ())?)
	local text = h.typed(name)
	local before: Post? = s.posts[name]
	local going = along.going(s, name)
	if (text == "" and not going) or (before and not before.failed and not before.sent) then
		return
	end
	if before and before.failed then
		-- One that could not be sent goes first, or the talk would be out of order.
		compose.back(s, h, name)
		text = h.typed(name)
	end
	text = if text == "" then words.ONLY else text
	local talk = s.writers[name] and s.writers[name].talk
	-- It leaves the field with the words, and is back there when they did not arrive.
	local draft = if going then s.along[name].draft else {}
	local function put(list)
		if going and s.along[name] then
			s.along[name].draft = list
		end
	end
	local function try()
		local post: Post = { text = text, about = about, along = draft, at = tern.now(), again = nil :: any }
		post.again = try
		s.posts[name], s.unsent[name] = post, nil
		put({})
		if talk then
			h.to_end()
		end
		send(text, function(problem, gone, result)
			if s.posts[name] ~= post then
				return
			end
			if not problem then
				-- In a talk it stays where it is until the talk itself shows it.
				post.sent = talk
				s.posts[name] = if talk then post else nil
				if after then
					after(result)
				end
			else
				put(draft)
				post.failed = if gone then "No connection. It is kept." else problem
				if not talk then
					compose.back(s, h, name)
					s.unsent[name] = post.failed
				end
			end
			compose.changed(s, name)
			h.render()
		end, going)
	end
	s.fields[name] = nil
	compose.changed(s, name)
	try()
end

return compose
