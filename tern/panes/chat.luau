-- The Chat page: the lead chat as it stands, inside the pane. What it shows comes from omp's own file, and what they write goes to the
-- chat that runs in Tern. Nothing here answers by itself.

local ui = tern.ui
local words = require("./words")

--- One question for news stays open this long at the server, and is given up a little later: then the server hangs.
local STAYS_MS = 12_000
local WAIT_MS = 17_000
--- Where nothing is known, or the last question got no answer, the next one is answered at once. Each that is not has twice the time.
local QUICK_MS, QUICK_MOST_MS = 5_000, 20_000
local GAP_MS = 20
--- While nobody seems to look. On a phone Tern cannot say so for certain, so it goes on, only slower.
local HIDDEN_MS = 5_000
--- A server that starts again is back within a moment.
local AGAIN_MS = 1_000
--- One that got lost is given up after this.
local LOST_MS = 30_000
--- An empty talk where one stood is hardly true, and believed only after this.
local BLANK_MS = 20_000
--- Restarting takes no longer than this. After that they may start it themselves.
local START_MS = 20_000
--- What was said last is kept, so that a pane that begins anew never stands empty.
local KEEP_MS, KEEP_MOST = 60_000, 12
local PAGE = 40
--- Tern takes no larger picture from a pane.
local MOST_PICTURE = 15 * 1024 * 1024
local FIELD = "chat-say"
--- What a file without words says, as in `chat-file.mjs`.
local ONLY_PICTURE = "See what I sent."

local chat = { id = "chat", label = "Chat", title = "Chat", every = 10_000, talk = true }

--- The server and this page are renewed one after the other, so an answer may be of the version before or after: what it does not
--- have is empty here. Nil when it is no answer at all.
local function whole(answer: any): any?
	if type(answer) ~= "table" or type(answer.items) ~= "table" then
		return nil
	end
	if type(answer.plus) ~= "table" then
		answer.plus = nil
	end
	for _, name in { "waits", "draft" } do
		if type(answer[name]) ~= "table" then
			answer[name] = {}
		end
	end
	for _, item in answer.items do
		if item.k == "work" and type(item.steps) ~= "table" then
			item.steps = {}
		elseif item.k == "answered" and type(item.answers) ~= "table" then
			item.answers = {}
		end
	end
	return answer
end

local kept_at = 0

--- The end of the talk without what came out of its steps.
local function keep(data)
	if tern.now() - kept_at < KEEP_MS or #data.items == 0 then
		return
	end
	kept_at = tern.now()
	local items = tern.json.array({})
	for i = math.max(1, #data.items - KEEP_MOST + 1), #data.items do
		local item = {}
		for name, value in data.items[i] do
			item[name] = value
		end
		if item.k == "work" then
			local steps = tern.json.array({})
			for n, step in item.steps do
				steps[n] = { id = step.id, name = step.name, title = step.title, target = step.target, status = if step.status == "error" then "error" else "done", at = step.at, took = step.took }
			end
			item.steps = steps
		end
		table.insert(items, item)
	end
	pcall(tern.kv.set, "chat", { items = items, open = data.open, there = data.there, model = data.model })
end

function chat.new()
	local ok, last = pcall(function()
		return whole(tern.kv.get("chat"))
	end)
	last = if ok then last else nil
	return { data = if last and #last.items > 0 then last else nil, kept = last ~= nil, blobs = {}, items = {}, most = PAGE, busy = {}, ids = {}, tries = 0 }
end

--- Asks for news and goes on asking as long as they are on this page, whatever comes back. What is shown stays until something
--- better is there. Each question says what is known here already.
local function follow(vs, h, first)
	local mine, quick = {}, vs.data == nil or vs.kept or vs.lost ~= nil
	vs.following, vs.asked_at = mine, tern.now()
	h.as_owner("/chat-window/view", { have = if vs.data then vs.data.rev else nil, most = vs.most, pane = h.pane(), wait = if quick then 0 else STAYS_MS }, function(answer, problem)
		if vs.following ~= mine then
			return
		end
		vs.following = nil
		answer = whole(answer)
		if answer and #answer.items == 0 and vs.data and #vs.data.items > 0 then
			vs.blank_at = vs.blank_at or tern.now()
			if tern.now() - vs.blank_at < BLANK_MS then
				answer, problem = nil, "The talk came back empty."
			end
		end
		if answer then
			if #answer.waits ~= (if vs.data then #vs.data.waits else 0) then
				h.moved("chat")
			end
			vs.data, vs.kept, vs.lost, vs.lost_at, vs.blank_at, vs.tries = answer, false, nil, nil, nil, 0
			vs.earlier = false
			keep(answer)
		else
			vs.lost, vs.lost_at, vs.tries = problem or "Huskyline gave an answer this pane cannot read.", vs.lost_at or tern.now(), vs.tries + 1
		end
		if first then
			first(vs.lost)
		end
		h.render()
		tern.timer(if vs.lost then AGAIN_MS elseif h.visible() then GAP_MS else HIDDEN_MS, function()
			if not vs.following and h.on("chat") then
				follow(vs, h)
			end
		end)
	end, if quick then math.min(QUICK_MS * 2 ^ vs.tries, QUICK_MOST_MS) else WAIT_MS)
end

function chat.load(vs, h, done)
	if not h.on("chat") then
		done(nil)
	elseif vs.following and tern.now() - vs.asked_at < LOST_MS then
		done(vs.lost)
	else
		follow(vs, h, done)
	end
end

local function reconnecting(): any
	return ui.node("shimmer", { key = "lost", text = "Reconnecting…" })
end

--- In place of a talk that was never read here, while the server does not answer.
function chat.lost(vs): { any }
	return words.nodes(
		reconnecting(),
		if vs.lost_at and tern.now() - vs.lost_at > START_MS then ui.node("row", { key = "start" }, { ui.button("Start Huskyline", { key = "go", size = "sm", actions = { click = "start" } }) }) else nil,
		ui.node("skeleton", { key = "body", shape = "rows", rows = 5 })
	)
end

-- ── What was said ────────────────────────────────────────────────────────────────────────────────────────────────────────

local function blob(vs, h, picture): string?
	if vs.blobs[picture.path] == nil then
		local ok, bytes = pcall(tern.fs.read, picture.path, MOST_PICTURE)
		vs.blobs[picture.path] = if ok and bytes then h.blob(bytes, picture.mime) else false
	end
	return vs.blobs[picture.path] or nil
end

--- Pictures of this Mac. A tap opens them over the page, all of a message to swipe through.
local function pictures(vs, h, item): any?
	if not item.pictures or #item.pictures == 0 then
		return nil
	end
	local nodes = {}
	for i, picture in item.pictures do
		local there = blob(vs, h, picture)
		nodes[i] = if there then ui.node("image", { key = `p{i}`, blob = there, alt = "Picture", max = { h = if #item.pictures == 1 then "28lines" else "12lines" }, actions = { click = `picture={item.id}|{i}` } }) else words.muted("A picture that is gone")
	end
	return ui.node("row", { key = "pictures", gap = "sm", wrap = true }, nodes)
end

--- What the sheet can show opens there. Anything else is for Tern.
local IN_SHEET = { film = true, sound = true, pdf = true, model = true, text = true, picture = true }

local function files(item): any?
	if not item.files or #item.files == 0 then
		return nil
	end
	local nodes = {}
	for i, file in item.files do
		nodes[i] = if IN_SHEET[file.kind] then ui.node("col", { key = `f{i}`, actions = { click = `media={item.id}|{i}` } }, { ui.node("attachment", { key = "file", name = file.name }) }) else ui.node("attachment", { key = `f{i}`, name = file.name, path = file.path })
	end
	return ui.node("row", { key = "files", gap = "sm", wrap = true }, nodes)
end

local STATUS = { done = "done", error = "error", running = "running", open = "running", cut = "error" }

--- All steps between two sentences, in one quiet line. A tap opens it, a tap on a step what came out.
local function work(item): any
	if #item.steps == 0 then
		return nil
	end
	local lines, bodies, first, now = {}, {}, nil, nil
	for i, step in item.steps do
		lines[i] = { id = step.id, title = step.title or "A step", target = step.target, status = STATUS[step.status] or "done", took = step.took, age = if step.status == "running" and step.at then math.max(0, words.now() - step.at) else nil }
		first = first or (step.name ~= "words" and step)
		now = if step.status == "running" then step else now
		if step.out and step.out ~= "" then
			table.insert(bodies, ui.node("code", { key = step.id, lang = "text", text = step.out, max = { h = "12lines" } }))
		end
	end
	return ui.node("trace", {
		key = "steps", variant = "summary", role = "huskyline.steps", summary = { ui.span(if now then now.title else (first or item.steps[1]).title, if now then nil else "muted") }, status = if now then "running" else "done", age = if now and now.at then math.max(0, words.now() - now.at) else nil, lines = lines,
	}, bodies)
end

--- `last`: nothing more was said in this turn, so all of it can be copied there.
local function draw(vs, h, item, last: boolean?): any?
	local kind = item.k
	if kind == "me" then
		return ui.node("message", { key = item.id, side = "end", time = words.clock(item.at) }, words.nodes(pictures(vs, h, item), files(item), if item.text ~= "" then words.plain(item.text) else nil))
	elseif kind == "said" then
		-- A picture of this Mac is drawn below the words, not in them.
		local own = string.gsub(item.text, "!%[([^%]\n]*)%]%(%s*/[^%)\n]+%)", "%1")
		return ui.node("col", { key = item.id, gap = "sm", role = "huskyline.said" }, words.nodes(h.said(own), pictures(vs, h, item), files(item), if last then ui.node("row", { key = "do" }, { ui.button("", { key = "copy", icon = "copy", size = "sm", variant = "quiet", title = "Copy", aria = "Copy this answer", actions = { click = `copy={item.id}` } }) }) else nil))
	elseif kind == "work" then
		return ui.node("col", { key = item.id, gap = "sm" }, words.nodes(work(item), pictures(vs, h, item)))
	elseif kind == "answered" then
		local lines = {}
		for i, one in item.answers do
			lines[i] = ui.node("col", { key = `a{i}`, gap = "none" }, { words.muted(one.question), words.plain(if one.answer ~= "" then one.answer else "No answer") })
		end
		return ui.node("message", { key = item.id, side = "end", time = words.clock(item.at) }, lines)
	elseif kind == "mark" then
		return ui.node("text", { key = item.id, role = "huskyline.between", spans = { ui.span(item.text, if item.bad then "warning" else "muted") } })
	end
	return nil
end

local SENT = { waiting = "Sent. It reads it at its next step", taken = "Sent. It reads it at its next step" }
local TROUBLE = { lost = "Not delivered: the lead chat was closed.", unsure = "Not sure this arrived." }

--- What they wrote and does not stand in the talk yet.
local function waits(vs, h, one): any
	local trouble = TROUBLE[one.state]
	return ui.node("col", { key = `w-{one.id}`, gap = "xs" }, words.nodes(
		ui.node("message", { key = "text", side = "end", time = words.clock(one.at), pending = not trouble, status = SENT[one.state] }, words.nodes(pictures(vs, h, one), files(one), if one.text ~= ONLY_PICTURE then words.plain(one.text) else nil)),
		if trouble then ui.node("row", { key = "do", gap = "sm", align = "center", justify = "end", wrap = true }, {
			ui.node("text", { key = "why", spans = { ui.span(trouble, "warning") } }),
			ui.button("Back into the field", { key = "back", size = "sm", icon = "undo", busy = vs.busy[one.id], actions = { click = h.tap("away", one.id) } }),
		}) elseif one.state == "waiting" then ui.node("row", { key = "do", justify = "end" }, {
			ui.button("Take back", { key = "back", size = "sm", variant = "quiet", icon = "undo", busy = vs.busy[one.id], actions = { click = h.tap("back", one.id) } }),
		}) else nil
	))
end

--- What it is writing right now.
local function live(vs, h): any?
	local now = vs.data.live
	if type(now) ~= "table" or type(now.text) ~= "string" or (now.text == "" and not now.thinks) then
		return nil
	end
	return ui.node("col", { key = "live", gap = "sm", role = "huskyline.said" }, words.nodes(if now.text ~= "" then words.markdown(now.text) else nil, if now.thinks then ui.node("shimmer", { key = "thinks", text = "Thinking" }) else nil))
end

--- Words that were said, wherever in the talk, and the talk around one of them.
local FIND = "chat-find"

function chat.inner(vs): string?
	return if not vs.find then nil elseif vs.find.place then `find-{vs.find.at}` else "find"
end

local function found(vs, h): { any }
	local find = vs.find
	local nodes = { ui.node("row", { key = "find", role = "huskyline.stay", gap = "sm", align = "center" }, words.nodes(
		ui.button(if find.place then "What was found" else "Back to the talk", { key = "back", size = "sm", variant = "quiet", icon = "arrow-left", actions = { click = "unfind" } }),
		if find.place then nil else h.field(FIND, { one = true, placeholder = "Find a word in this talk", grow = 1 }),
		if find.place then nil else ui.button("", { key = "go", icon = "search", title = "Find", aria = "Find", busy = vs.busy.find, actions = { click = "look" } })
	)) }
	if find.place then
		for _, item in find.place do
			local node = draw(vs, h, item, true)
			if node then
				table.insert(nodes, node)
			end
		end
	elseif find.found and #find.found == 0 then
		table.insert(nodes, words.muted(`“{find.text}” was not said here.`))
	elseif find.found then
		for i, hit in find.found do
			table.insert(nodes, ui.node("card", { key = `h{i}`, actions = { click = `hit={hit.at}` } }, {
				words.muted(words.dots({ if hit.k == "me" then "You" else "The lead", if hit.time then words.when(hit.time) else nil }, 2)),
				words.plain(hit.text),
			}))
		end
	end
	return nodes
end

function chat.view(vs, h): { any }
	if vs.find then
		return found(vs, h)
	end
	local nodes = {}
	if not vs.data.there then
		table.insert(nodes, ui.node("empty", { key = "empty", icon = "message", title = "No lead chat yet", text = "It is made with the three dots on top." }))
	end
	if vs.data.more then
		table.insert(nodes, ui.node("row", { key = "earlier", justify = "center" }, { ui.button("Earlier", { key = "more", size = "sm", variant = "quiet", icon = "arrow-up", busy = vs.earlier, actions = { click = "earlier" } }) }))
	end
	for i, item in vs.data.items do
		local after = vs.data.items[i + 1]
		local node = draw(vs, h, item, if after then after.k == "me" else not vs.data.working)
		if node then
			table.insert(nodes, node)
		end
	end
	local last = vs.data.items[#vs.data.items]
	if last and last.k == "mark" and last.bad and not vs.data.working and vs.data.open and #vs.data.waits == 0 then
		table.insert(nodes, ui.node("row", { key = "retry", justify = "center" }, { ui.button("Try again", { key = "again", size = "sm", icon = "repeat", busy = vs.busy.retry, actions = { click = h.tap("retry") } }) }))
	end
	local writes = live(vs, h)
	if writes then
		table.insert(nodes, writes)
	end
	for _, one in vs.data.waits do
		table.insert(nodes, waits(vs, h, one))
	end
	-- Until the talk or the list above shows it, it stands here as it was sent.
	local mine = h.posted(FIELD, function()
		for _, one in vs.data.waits do
			if one.id == vs.sent then
				return true
			end
		end
		return vs.sent_rev ~= nil and vs.sent_rev ~= vs.data.rev
	end)
	if mine then
		table.insert(nodes, mine)
	end
	return nodes
end

--- What will go along: small pictures, each with a way to leave it out.
local function chosen_pictures(vs, h): any?
	if #vs.data.draft == 0 then
		return nil
	end
	local nodes = {}
	for i, picture in vs.data.draft do
		local still = if picture.mime then blob(vs, h, { path = picture.file, mime = picture.mime }) else nil
		nodes[i] = ui.node("row", { key = picture.id, gap = "none", align = "start" }, {
			if still then ui.node("image", { key = "still", blob = still, alt = picture.name, max = { h = "4lines" } }) else ui.node("attachment", { key = "file", name = picture.name }),
			ui.button("", { key = "away", icon = "x", size = "sm", variant = "quiet", title = "Leave it out", aria = `Leave out {picture.name}`, busy = vs.busy[picture.id], actions = { click = h.tap("unpicture", picture.id) } }),
		})
	end
	return ui.node("row", { key = "draft", gap = "sm", wrap = true }, nodes)
end

--- On the phone the + is a page as small as a button: only a page can bring up the phone's own camera, photos and files. The first tap
--- gives it the keyboard, so that Tern leaves it alone while they look for a photo, and it shows its three ways; the next one takes
--- one of them. `pane.css` shows the + for the screen it is on.
local function plus(vs, h): any
	local page = vs.data.plus
	return ui.node("row", { key = "add", role = if page and page.open then "huskyline.ways.open" else nil, gap = "none", align = "end" }, words.nodes(
		if page then ui.node("web", { key = "phone", role = "huskyline.plus.phone", hidden = true, url = page.at, title = "Add photos and files", w = if page.open then 230 else 44, h = if page.open then 150 else 44 }) else nil,
		ui.button("", { key = "plus", role = "huskyline.plus", icon = "plus", variant = "quiet", title = "Add photos and files", aria = "Add photos and files", busy = vs.busy.pick, actions = { click = h.tap("pick") } })
	))
end

--- What it does and how to end that; while it does nothing, which model it is. A tap on that changes it.
local function state(vs, h): any?
	local data = vs.data
	-- Here and not at the top of the talk, where nobody would see it.
	if vs.lost then
		return ui.node("row", { key = "state", align = "center" }, { reconnecting() })
	end
	local model = if data.model_id then ui.button(words.dots({ data.model, if data.level and data.level ~= "auto" then data.level else nil }, 2), { key = "model", size = "sm", variant = "quiet", iconEnd = "chevron-down", title = "Model and how long it thinks", actions = { click = "pop=view" } }) else nil
	if not data.working and not data.shortens and not model then
		return nil
	end
	return ui.node("row", { key = "state", gap = "sm", align = "center", justify = "between" }, words.nodes(
		if data.shortens then ui.node("shimmer", { key = "works", text = "Making room: it sums up the older part of the talk", lines = 1, grow = 1, basis = 0 }) elseif data.working then ui.node("shimmer", { key = "works", text = words.dots({ "Working", data.doing }, 2), lines = 1, grow = 1, basis = 0 }) else model,
		if data.working and data.turn then ui.button("Stop", { key = "stop", size = "sm", icon = "stop", busy = vs.busy.stop, actions = { click = h.tap("stop", tostring(data.turn)) } }) else nil
	))
end

--- The models omp has a login for, and how long this one may think.
function chat.pop(vs, h): any
	local all, data = vs.models, vs.data
	if not all and not vs.busy.models then
		vs.busy.models = true
		h.as_owner("/chat-window/models", {}, function(answer, problem)
			vs.busy.models = nil
			vs.models = if type(answer) == "table" and type(answer.models) == "table" and type(answer.levels) == "table" then answer else { models = {}, levels = {}, problem = problem or "omp named no models" }
			h.render()
		end)
	end
	if not all then
		return h.pop("model", "Model", { ui.node("shimmer", { key = "asks", text = "Asking omp…" }) })
	elseif all.problem then
		return h.pop("model", "Model", { words.plain(all.problem, "error") })
	end
	local levels, models, groups = {}, {}, {}
	for i, level in all.levels do
		levels[i] = ui.button(level, { key = `l{i}`, size = "sm", variant = "quiet", on = level == data.level, busy = vs.busy[`level {level}`], actions = { click = h.tap("level", level) } })
	end
	for i, model in all.models do
		if not groups[model.by] then
			groups[model.by] = {}
			table.insert(models, model.by)
		end
		table.insert(groups[model.by], ui.button(model.name, { key = `m{i}`, variant = "quiet", on = model.id == data.model_id, busy = vs.busy[`model {model.id}`], disabled = data.working, actions = { click = h.tap("model", model.id) } }))
	end
	-- omp knows hundreds: those of one company stand behind one line.
	for i, by in models do
		models[i] = h.fold(`by-{string.gsub(by, "%W", "-")}`, words.dots({ by, #groups[by] }, 2), { ui.node("col", { key = "all", gap = "none" }, groups[by]) })
	end
	return h.pop("model", "Model", words.nodes(
		ui.node("col", { key = "levels", gap = "xs" }, { words.muted("How long it thinks"), ui.node("row", { key = "all", gap = "xs", wrap = true }, levels) }),
		if data.working then words.muted("The model can be changed when it is done.") else nil,
		ui.node("col", { key = "models", gap = "none" }, models)
	))
end

function chat.dock(vs, h): { any }
	if vs.find then
		return {}
	end
	local data = vs.data
	return words.nodes(
		state(vs, h),
		if not data.open and data.there then ui.node("row", { key = "closed", gap = "sm", align = "center", justify = "between", wrap = true }, {
			words.muted("The lead chat is closed. You can read it."),
			ui.button("Open in omp", { key = "omp", size = "sm", icon = "terminal", busy = vs.busy.omp, actions = { click = h.tap("omp") } }),
		}) else nil,
		chosen_pictures(vs, h),
		h.write(FIELD, { key = "write", ready = #data.draft > 0, first = plus(vs, h), verb = "say", placeholder = "Say something", title = "Send", talk = true, lines = 8, off = not data.open })
	)
end

--- Behind the three dots on top.
function chat.more(vs, h): any
	return ui.node("col", { key = "more", gap = "xs" }, words.nodes(
		ui.node("row", { key = "finds" }, { ui.button("Find a word in this talk", { key = "find", size = "sm", icon = "search", actions = { click = "find" } }) }),
		if vs.data and vs.data.model and not vs.data.model_id then words.muted(`It runs on {vs.data.model}. The model is changed in omp.`) else nil,
		ui.node("row", { key = "do" }, { ui.button("Open in omp", { key = "omp", size = "sm", icon = "terminal", busy = vs.busy.omp, actions = { click = h.tap("omp") } }) })
	))
end

-- ── What they do ─────────────────────────────────────────────────────────────────────────────────────────────────────────

local function tell(vs, h, at: string, action: string, body, after: ((any) -> ())?)
	if vs.busy[at] then
		return
	end
	vs.busy[at] = true
	h.as_owner(`/chat-window/{action}`, body, function(answer, problem)
		vs.busy[at] = nil
		if problem then
			h.toast("error", problem)
		elseif after then
			after(answer)
		end
		h.render()
	end)
end

function chat.tap(vs, h, verb: string, arg: string)
	if verb == "say" then
		local function body(text: string)
			-- The same words sent again, after no answer came, are the same message.
			if not vs.sending or vs.sending.text ~= text then
				vs.sending = { id = string.sub(h.new_word(), 1, 24), text = text }
			end
			vs.sent, vs.sent_rev = vs.sending.id, nil
			-- As they stand there when it goes, also when it is tried again.
			local along = tern.json.array({})
			for i, picture in vs.data.draft do
				along[i] = picture.id
			end
			return { id = vs.sending.id, text = text, pictures = along }
		end
		local function sent()
			vs.sending = nil
			vs.sent_rev = vs.data and vs.data.rev
		end
		if h.typed(FIELD) ~= "" then
			h.post(FIELD, "/chat-window/send", body, sent)
		elseif #vs.data.draft > 0 then
			tell(vs, h, "say", "send", body(""), sent)
		end
	elseif verb == "retry" then
		tell(vs, h, "retry", "send", { id = string.sub(h.new_word(), 1, 24), text = "Try again." })
	elseif verb == "pick" then
		tell(vs, h, "pick", "pick", { pane = h.pane() })
	elseif verb == "stop" then
		tell(vs, h, "stop", "stop", { turn = tonumber(arg) })
	elseif verb == "model" then
		tell(vs, h, `model {arg}`, "model", { id = arg }, function()
			vs.models = nil
			h.close_pop()
		end)
	elseif verb == "level" then
		tell(vs, h, `level {arg}`, "level", { level = arg }, h.close_pop)
	elseif verb == "unpicture" then
		tell(vs, h, arg, "unpicture", { id = arg })
	elseif verb == "away" or verb == "back" then
		tell(vs, h, arg, verb, { id = arg }, function(answer)
			local since = h.typed(FIELD)
			h.type(FIELD, if since ~= "" and answer.text ~= "" then `{answer.text}\n{since}` else answer.text .. since)
		end)
	elseif verb == "omp" and not vs.busy.omp then
		vs.busy.omp = true
		h.ask("leadOpen", {}, function(answer, problem)
			vs.busy.omp = nil
			h.close_pop()
			if problem then
				h.toast("error", problem)
			else
				h.toast("success", if h.wide then answer.opened else `{answer.opened}. On the phone, tap it in Tern's own list of chats.`)
			end
			h.render()
		end, 60_000)
	end
end

--- Files of this Mac that are dropped on the page or pasted come as their paths. They go along like those of the phone.
function chat.paste(vs, h, name: string?, text: string): boolean
	if (name and name ~= FIELD) or #text > 8000 or not string.match(text, "^%s*['\"]?[~/]") then
		return false
	end
	h.as_owner("/chat-window/attach", { text = text }, function(answer, problem)
		if problem then
			h.toast("error", problem)
		end
		if problem or answer.added == 0 then
			h.insert(FIELD, text)
		end
		h.render()
	end, 60_000)
	return true
end

local function look(vs, h)
	local text = h.typed(FIND)
	if text == "" or vs.busy.find then
		return
	end
	tell(vs, h, "find", "find", { text = text }, function(answer)
		if vs.find then
			vs.find = { text = text, found = if type(answer.found) == "table" then answer.found else {} }
		end
	end)
	h.stop_typing()
	h.render()
end

function chat.enter(vs, h, name: string): boolean
	if name ~= FIND then
		return false
	end
	look(vs, h)
	return true
end

function chat.act(vs, h, act: string, value: string)
	if act == "find" then
		vs.find = {}
		h.close_pop()
		h.render()
	elseif act == "unfind" then
		vs.find = if vs.find and vs.find.place then { text = vs.find.text, found = vs.find.found } else nil
		h.stop_typing()
		h.render()
		if not vs.find then
			h.to_end()
		end
	elseif act == "look" then
		look(vs, h)
	elseif act == "hit" then
		tell(vs, h, value, "around", { at = tonumber(value) }, function(answer)
			if vs.find and type(answer.items) == "table" then
				vs.find.place, vs.find.at = answer.items, value
				h.start_at(answer.id)
			end
		end)
	elseif act == "copy" then
		for _, list in { vs.data.items, if vs.find then vs.find.place or {} else {} } do
			for _, item in list do
				if item.id == value then
					h.copy(item.text)
					h.toast("success", "Copied")
					return
				end
			end
		end
	elseif act == "earlier" then
		vs.most, vs.earlier = vs.most + PAGE, true
		-- The question that is open was for less.
		follow(vs, h)
	elseif act == "picture" or act == "media" then
		local id, at = string.match(value, "^(.*)|(%d+)$")
		local item
		for _, list in { vs.data.items, vs.data.waits, if vs.find then vs.find.place or {} else {} } do
			for _, one in list do
				item = if one.id == id then one else item
			end
		end
		if item then
			if act == "media" then
				local file = item.files[tonumber(at)]
				h.sheet({ id = `chat:{file.path}`, title = file.name, files = { { kind = file.kind, file = file.path } }, look = if file.kind == "pdf" then "/chat-window/open" else nil })
			else
				local all = {}
				for i, picture in item.pictures do
					all[i] = { kind = "picture", blob = blob(vs, h, picture) }
				end
				h.sheet({ id = `chat:{id}`, title = "Pictures", files = all, at = tonumber(at) })
			end
		end
	end
end

return chat
