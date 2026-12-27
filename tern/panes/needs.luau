-- "Needs you": what waits for you, and "Being done": what became of your answers, which Today and Requests show. The rules are the
-- server's (src/needs.mjs), the same as for the page: which yes counts, and that what they did not see as it is now is refused.

local ui = tern.ui
local words = require("./words")

local KIND = { question = "Question", approval = "Approval", todo = "For you to do" }
local ICON = { question = "help", approval = "shield", todo = "list-checks" }
--- Comments that need no keyboard. A tap only writes them into the field; it sends nothing.
local READY = { "old, not needed", "later", "ask me tomorrow" }
local COVERS = { { "changes", "What changes" }, { "risk", "Risk" }, { "tested", "How it was tested" } }
--- Where something they answer may stand.
local LISTS = { "open", "doing", "ready", "snoozed" }

local needs = { id = "needs", label = "Needs", title = "Needs you" }

function needs.new(saved)
	return { pending = (saved and saved.pending) or {}, asked = (saved and saved.asked) or {}, sending = {}, notes = {}, picks = {}, gone = {}, turn = 0, made = 0 }
end

function needs.save(vs)
	return { pending = vs.pending, asked = vs.asked }
end

function needs.count(vs): number?
	return vs.data and vs.data.count
end

local function item_of(vs, id: string)
	for _, list in { vs.data.open, vs.data.doing, vs.data.snoozed } do
		for _, item in list do
			if item.id == id then
				return item
			end
		end
	end
	return nil
end

--- Keeps open what is being read when something more urgent arrives above it.
local function settle(vs, h)
	local shape, still = {}, false
	for i, item in vs.data.open do
		shape[i] = `{item.id}:{item.version}`
		if item.id == vs.back then
			-- Undone just now, so it opens again.
			vs.selected, vs.card, vs.back = vs.back, vs.back, nil
		end
		still = still or item.id == vs.selected
	end
	for _, item in vs.data.doing do
		table.insert(shape, `doing {item.id}:{item.version}`)
	end
	if not still then
		vs.selected = vs.data.open[1] and vs.data.open[1].id
	end
	local now = table.concat(shape, " ")
	if vs.shape and vs.shape ~= now then
		h.moved("needs")
	end
	vs.shape = now
end

--- Takes one out of a list, and says where it stood.
local function take(vs, name: string, id: string): (any?, number)
	for i, item in vs.data[name] do
		if item.id == id then
			table.remove(vs.data[name], i)
			if name == "open" then
				vs.data.count -= 1
			end
			return item, i
		end
	end
	return nil, 0
end

--- What was just dealt with leaves at once, without waiting for the server, and stays away from what was read before the server
--- had the answer.
local function leave(vs, h, ids: { string })
	for _, id in ids do
		for _, name in LISTS do
			local item, at = take(vs, name, id)
			if item and not vs.gone[id] then
				vs.gone[id] = { item = item, list = name, at = at }
			end
		end
	end
	vs.times = nil
	settle(vs, h)
end

--- The server has it. What is read from now on is right.
local function arrived(vs, ids: { string })
	vs.turn += 1
	for _, id in ids do
		if vs.gone[id] then
			vs.gone[id].turn = vs.turn
		end
	end
end

--- It did not go out, so it stands where it stood.
local function come_back(vs, h, ids: { string })
	for i = #ids, 1, -1 do
		local id = ids[i]
		local was = vs.gone[id]
		vs.gone[id] = nil
		if was and not item_of(vs, id) then
			local list = vs.data[was.list]
			table.insert(list, math.min(was.at, #list + 1), was.item)
			if was.list == "open" then
				vs.data.count += 1
			end
		end
	end
	settle(vs, h)
end

function needs.load(vs, h, done)
	local turn = vs.turn
	h.ask("needs", {}, function(data, problem)
		if not data then
			done(problem)
			return
		end
		vs.data = data
		for id, was in vs.gone do
			if was.turn and turn >= was.turn then
				vs.gone[id] = nil
			else
				local item, at = take(vs, was.list, id)
				if item then
					was.item, was.at = item, at
				end
			end
		end
		-- When the first of them starts, their lines say something else.
		local next_: number? = nil
		for _, item in data.doing do
			local hold = item.stand.hold
			if hold and (not next_ or hold["until"] < next_) then
				next_ = hold["until"]
			end
		end
		if next_ and next_ ~= vs.next_ then
			tern.timer(math.max(0, next_ - words.now()) + 1_000, function()
				h.reload("needs")
			end)
		end
		vs.next_ = next_
		-- A tick is for what was read: it goes when the item closes or changes.
		local open = {}
		for _, item in data.open do
			open[item.id] = item.version
			vs.asked[item.id] = item.question
		end
		settle(vs, h)
		for id, version in vs.picks do
			if open[id] ~= version then
				vs.picks[id] = nil
			end
		end
		-- An answer that arrived, though the reply to it was lost, needs no second tap.
		local there = {}
		for _, list in { data.doing, data.doneToday, data.history } do
			for _, item in list do
				if item.answer and item.answer.submission then
					there[item.answer.submission] = true
				end
			end
		end
		for id, pending in vs.pending do
			if there[pending.submission] then
				vs.pending[id] = nil
				vs.notes[id] = nil
				-- What was written since was never sent, so it stays.
				if h.typed(id) == pending.words then
					h.clear(id)
				end
			end
		end
		local drafts = h.drafts("need-")
		for id in vs.asked do
			if not item_of(vs, id) and not drafts[string.sub(id, 6)] then
				vs.asked[id] = nil
			end
		end
		done(nil)
	end)
end

--- One word for one answer: the same answer sent again keeps it, so that it never counts twice.
local function submission(vs, id: string): string
	vs.made += 1
	return `pane-{string.sub(tern.sha256(`{id}|{os.time()}|{os.clock()}|{math.random()}|{vs.made}`), 1, 32)}`
end

local function same(a, b): boolean
	return a.choice == b.choice and a.reject == b.reject and a.words == b.words and a.version == b.version
end

--- `id` when only one of several goes back.
local function undo(h, sent: string, kept: { [string]: string }, id: string?)
	h.as_owner("/needs/undo", { submission = sent, id = id }, function(_, problem)
		if problem then
			h.toast("error", `Not undone. {problem}`)
		else
			for name, text in kept do
				h.type(name, text)
			end
		end
		h.reload("needs")
		h.render()
	end)
end

--- Sends one tap. Yes to an approval goes with a value the server gives for this tap on this card alone.
local function post(h, path: string, body: any, card: { id: string, version: any }?, done)
	body.device = if h.phone() then "phone" else "Mac"
	if not card then
		h.as_owner(path, body, done)
		return
	end
	h.as_owner("/needs/once", card, function(got, problem, refused)
		if not got then
			done(nil, problem, refused)
			return
		end
		body.once = got.once
		h.as_owner(path, body, done)
	end)
end

--- The card leaves with the tap, and Undo stands there at once. When it could not be sent it comes back and says so.
local function send(vs, h, item, answer)
	local id = item.id
	if vs.sending[id] then
		return
	end
	answer.words = h.typed(id)
	local last = vs.pending[id]
	answer.submission = if last and same(last, answer) then last.submission else submission(vs, id)
	vs.pending[id] = answer
	vs.sending[id] = true
	vs.notes[id] = nil
	h.stop_typing()
	leave(vs, h, { id })
	local yes = item.kind == "approval" and answer.choice == "Yes"
	local kept = if answer.words ~= "" then { [id] = answer.words } else {}
	local changed_mind = false
	local withdraw = h.offer_undo(if answer.reject then "Rejected"
		elseif yes and item.confirm then "The lead asks you once more in the chat"
		elseif yes then "Your yes. It starts in a minute"
		elseif answer.choice == "Accept" then "Accepted. It starts in a minute"
		else "Sent", function()
		vs.back = id
		if vs.sending[id] then
			changed_mind = true
			come_back(vs, h, { id })
			h.render()
		else
			undo(h, answer.submission, kept)
		end
	end)
	post(h, "/needs/answer", {
		id = id, version = answer.version, choice = answer.choice, reject = answer.reject, words = answer.words, submission = answer.submission,
	}, if yes then { id = id, version = answer.version } else nil, function(_, problem, refused)
		vs.sending[id] = nil
		if problem then
			withdraw()
			-- The server said no: nothing waits to be sent. Otherwise the same tap again is the same answer.
			if refused then
				vs.pending[id] = nil
			end
			if not changed_mind then
				vs.back = id
				vs.notes[id] = if refused then problem else "Not sent: no connection, so it is back here. What you wrote is kept. Tap again."
				h.toast("error", if refused then problem else "Your answer was not sent. The question is back on the list.")
			end
			come_back(vs, h, { id })
		else
			vs.pending[id] = nil
			arrived(vs, { id })
			if h.typed(id) == answer.words then
				h.clear(id)
			end
			if changed_mind then
				undo(h, answer.submission, kept)
			end
		end
		h.reload("needs")
		h.render()
	end)
end

--- The project of an item, when the settings name its working days: { project, label, direct, until, open }.
local function work_of(vs, item): any?
	for _, one in vs.data.work or {} do
		if item.work == one.project then
			return one
		end
	end
	return nil
end

--- `work` puts the day it begins again first.
local function snooze_times(work: any?): { { label: string, until_: string } }
	local now = os.date("*t")
	local function at(days: number, hour: number): string
		return os.date(`%Y-%m-%dT{string.format("%02d", hour)}:00:00`, os.time({ year = now.year, month = now.month, day = now.day + days, hour = 12 })) :: string
	end
	-- Sunday is 1. Up at two in the morning, it is still the evening before.
	local wday = if now.hour < 5 then (now.wday + 5) % 7 + 1 else now.wday
	local monday = (9 - wday) % 7
	monday = (if monday == 0 then 7 else monday) - (if now.hour < 5 then 1 else 0)
	local times = { { label = "1 hour", until_ = os.date("%Y-%m-%dT%H:%M:%S", os.time() + 3600) } }
	if now.hour < 17 then
		table.insert(times, { label = "This evening", until_ = at(0, 18) })
	end
	table.insert(times, { label = "Tomorrow", until_ = at(1, 8) })
	table.insert(times, { label = "Next week", until_ = at(monday, 8) })
	if work then
		table.insert(times, 1, { label = work.label, until_ = work["until"] })
	end
	return times
end

local function all_button(vs, h, work, icon: string?)
	return ui.button(`All {work.project} until {work.label}`, { key = `all-{work.project}`, icon = icon, busy = vs.sending[work.project] == true, actions = { click = h.tap("putoff", `{work.project}|{work["until"]}`) } })
end

--- The button that shows the times, and the times while they show. `where` starts what each of them sends.
local function snooze_button(vs, name: string, busy: boolean)
	return ui.button("Snooze", { key = "snooze", icon = "clock", on = vs.times == name, disabled = busy, actions = { click = `times={name}` } })
end
local function snooze_row(vs, h, name: string, verb: string, where: string, work: any?)
	if vs.times ~= name then
		return nil
	end
	local buttons = {}
	-- What stands beside the button already is not said again.
	local first = work and not (work.direct and verb == "snooze")
	for i, time in snooze_times(if first then work else nil) do
		table.insert(buttons, ui.button(time.label, { key = if first then (if i == 1 then "work" else `time{i - 1}`) else `time{i}`, actions = { click = h.tap(verb, where .. time.until_) } }))
	end
	if work then
		table.insert(buttons, all_button(vs, h, work, nil))
	end
	return ui.node("row", { key = "times", gap = "sm", wrap = true }, buttons)
end

--- On the days off, and from noon before them, the day work begins again needs no menu.
local function direct_button(h, work: any?, where: string, busy: boolean)
	if not (work and work.direct) then
		return nil
	end
	return ui.button(work.label, { key = "until", icon = "clock", disabled = busy, aria = `Put off until {work.label}`, actions = { click = h.tap("snooze", where .. work["until"]) } })
end

local function ready_words(name: string)
	local chips = {}
	for i, text in READY do
		table.insert(chips, ui.button(text, { variant = "quiet", size = "sm", actions = { click = `write={name}:{i}` } }))
	end
	return ui.node("row", { key = "ready", gap = "xs", wrap = true }, chips)
end

local function facts_of(item): string
	return words.dots({ item.project, KIND[item.kind], item.urgency == "low" and "No rush", item.due and `Due {words.day(item.due)}` }, 4)
end

--- The answers an item offers. An approval and a to-do a chat can do have Accept; an item with answers of its own keeps
--- those.
local function choices(item): { { choice: string, label: string, first: boolean } }
	if item.kind == "approval" or item.accepts == "Accept" then
		return { { choice = item.accepts, label = "Accept", first = true } }
	end
	local offered = {}
	for _, choice in item.choices do
		if choice ~= "Not mine" then
			local best = choice == item.recommended
			table.insert(offered, { choice = choice, label = if best then `{choice} · recommended` else choice, first = best })
		end
	end
	return offered
end

--- What only an agent would ask for.
local function technical(item): any
	return words.muted(words.dots({ item.covers.commit and `commit {item.covers.commit}`, item.id, `version {item.version}` }, 3))
end

--- What they write in the lead chat to confirm.
local function yes_to(item): string
	return `Yes: {item.question}`
end

local function covers(item)
	local rows = { { "Project", item.project } }
	for _, part in COVERS do
		if item.covers[part[1]] then
			table.insert(rows, { part[2], item.covers[part[1]] })
		end
	end
	return ui.node("col", { key = "covers", gap = "xs" }, { words.muted("Your yes covers exactly this:"), ui.kv(rows) })
end

--- All of one thing they answered, opened in its line, with what they can still do.
local function answered(vs, h, item): { any }
	local where = `{item.id}:{item.version}:`
	local busy = vs.sending[item.id] == true
	local word = item.stand.state == "word" and not item.stand.hold
	local answer = item.answer
	local said = if not answer then nil
		elseif answer.choice == "Yes" then "You said yes"
		elseif answer.choice == "Accept" then "You accepted it"
		else `You answered{if answer.choice then ` “{answer.choice}”` else ""}`
	local nodes = words.nodes(
		if item.fromMessage then words.plain(item.background) else h.said(item.background, true),
		if said then words.muted(`{said}{if answer.from then ` on the {answer.from}` else ""} {words.when(answer.at)}`) else nil,
		if answer and answer.words then words.plain(answer.words) else nil
	)
	for _, heard in item.said or {} do
		if heard.version == item.version then
			table.insert(nodes, words.muted(`In the chat you said: {heard.words}`))
		end
	end
	if word then
		local work = work_of(vs, item)
		table.insert(nodes, words.plain("One step is left. Write this in the lead chat:"))
		table.insert(nodes, words.plain(yes_to(item), "strong"))
		table.insert(nodes, ui.node("row", { key = "do", gap = "sm", wrap = true }, words.nodes(
			ui.button("Copy and open the lead chat", { key = "lead", variant = "primary", icon = "sparkle", actions = { click = h.tap("lead", item.id) } }),
			ui.button("Take back my yes", { key = "change", disabled = busy, actions = { click = h.tap("takeback", item.id) } }),
			ui.button("Reject · not required", { key = "reject", variant = "danger", busy = busy, actions = { click = h.tap("reject", where) } }),
			direct_button(h, work, where, busy),
			snooze_button(vs, item.id, busy)
		)))
		local times = snooze_row(vs, h, item.id, "snooze", where, work)
		if times then
			table.insert(nodes, times)
		end
	elseif answer and answer.choice == "Yes" and answer.via == "page" and item.kind == "approval" and not item.stand.hold and item.stand.state ~= "done" then
		table.insert(nodes, ui.node("row", { key = "do" }, { ui.button("Take back my yes", { key = "change", size = "sm", disabled = busy, actions = { click = h.tap("takeback", item.id) } }) }))
	end
	if item.covers then
		table.insert(nodes, h.fold(`covers-{item.id}`, "What your yes covers", { covers(item), technical(item) }))
	end
	if vs.notes[item.id] then
		table.insert(nodes, words.plain(vs.notes[item.id], "warning"))
	end
	return nodes
end

--- One line of "Being done": what it is, how it stands and who is on it. While it can be undone the time runs in it.
local function stand_line(vs, h, item): any
	local stand, open = item.stand, vs.being == item.id
	local left = if stand.hold then stand.hold["until"] - words.now() else 0
	local says = stand.says
	if stand.hold then
		local clock = string.format("%d:%02d", left // 60_000, left // 1_000 % 60)
		says = if left <= 0 then "Starts now" elseif stand.state == "word" then `Goes to the lead in {clock}` else `Starts in {clock}`
	end
	local text = ui.node("col", { key = "text", gap = "xs", grow = 1, basis = 0, actions = { click = `being={item.id}` } }, {
		ui.node("text", { key = "what", spans = { ui.span(item.question, if open then "strong" else nil) }, lines = if open then nil else 2 }),
		ui.text({ ui.span(says, if left > 0 or stand.state == "working" then "accent" else "muted"), ui.span(` · {words.dots({ item.project, stand.who }, 2)}`, "muted") }),
	})
	local top = ui.node("row", { key = "top", gap = "sm", align = "start" }, words.nodes(
		text,
		if left > 0 then ui.button("Undo", { key = "unsay", icon = "undo", size = "sm", actions = { click = h.tap("unsay", `{item.id}:{item.version}:{stand.hold.submission}`) } }) else nil
	))
	return ui.node("col", { key = `being-{item.id}`, gap = "md" }, if open then { top, table.unpack(answered(vs, h, item)) } else { top })
end

--- What they answered and somebody acts on, and what of it was finished today. `most` lines on a page that is not only for this.
function needs.doing(vs, h, most: number?, project: string?): any?
	if not vs.data then
		return nil
	end
	local function of(list)
		local mine = {}
		for _, item in list do
			if not project or project == "" or item.project == project then
				table.insert(mine, item)
			end
		end
		return mine
	end
	local going, over = of(vs.data.doing), of(vs.data.doneToday)
	if #going + #over == 0 then
		return nil
	end
	local nodes, runs = {}, false
	if #going > 0 then
		table.insert(nodes, ui.rule(`Being done · {#going}`))
	end
	for i, item in going do
		runs = runs or (item.stand.hold ~= nil and item.stand.hold["until"] > words.now())
		if i <= (most or #going) or vs.being == item.id then
			table.insert(nodes, stand_line(vs, h, item))
		end
	end
	if most and #going > most then
		table.insert(nodes, ui.button(`See all {#going}`, { key = "all-doing", size = "sm", variant = "quiet", icon = "arrow-right", actions = { click = "go=requests" } }))
	end
	if #over > 0 then
		local done = {}
		for i, item in over do
			done[i] = ui.node("col", { key = item.id, gap = "xs" }, { words.plain(item.question), words.muted(words.dots({ item.stand.says, item.project, item.stand.note }, 3)) })
		end
		table.insert(nodes, h.fold("done-today", `{#over} done today`, { ui.node("col", { key = "list", gap = "md" }, done) }))
	end
	-- Drawn again each second for as long as the time runs.
	if runs and (not vs.ticks or words.now() >= vs.ticks) then
		vs.ticks = words.now() + 1_000
		h.for_a_while(20)
	end
	return ui.node("col", { key = "doing", gap = "md" }, nodes)
end

local function detail(vs, h, item)
	local id = item.id
	local busy = vs.sending[id] == true
	local where = `{id}:{item.version}:`
	local nodes = {
		ui.node("text", { key = "question", spans = { ui.span(item.question, "title") } }),
		ui.text({ ui.span(if item.urgency == "urgent" then "Urgent · " else "", "error strong"), ui.span(facts_of(item), "muted") }),
		if item.fromMessage then words.plain(item.background) else h.said(item.background, true),
	}
	if item.back then
		table.insert(nodes, 3, words.plain(item.back, "warning"))
	end
	if item.draft then
		table.insert(nodes, ui.node("col", { key = "draft", gap = "sm" }, {
			words.muted("The answer, ready to send:"),
			words.plain(item.draft, "strong"),
			ui.button(if vs.copied == item.draft then "Copied" else "Copy the answer", { key = "copy", size = "sm", actions = { click = h.tap("copy", id) } }),
		}))
	end
	local function note(text: string?, style: string)
		if text then
			table.insert(nodes, words.plain(text, style))
		end
	end
	if item.covers then
		table.insert(nodes, covers(item))
		table.insert(nodes, h.fold(`technical-{id}`, "For the technically minded", { technical(item) }))
	end
	note(if item.kind ~= "approval" then nil elseif item.confirm then "The lead asks you once more in the chat." else "Your yes counts. You can undo it for a minute, then the lead starts.", "muted")
	note(if item.doable then "Accept: the lead starts on it in a minute." else nil, "muted")
	note(if item.onlyYou then `Only you: {item.onlyYou}` else nil, "warning")
	note(if item.fromMessage and item.accepts and table.find(item.choices, item.project) then `Accept puts it on the {item.accepts} list.` else nil, "muted")
	for _, said in item.said or {} do
		note(if said.version == item.version then `Noted by the chat “{said.recordedBy}”, in your words: {said.words}` else nil, "muted")
	end
	note(if item.blocks then `Waiting on this: {item.blocks}` else nil, "warning")
	local last = item.earlier[#item.earlier]
	note(if last then `You said {if last.choice then `“{last.choice}”` else "something"} {words.when(last.at)}. That no longer counts.` else nil, "muted")
	note(`Asked by {item.askedBy}, {words.when(item.askedAt)}`, "muted")

	local buttons = {}
	for i, offer in choices(item) do
		table.insert(buttons, ui.button(offer.label, {
			key = `choice{i}`, variant = if offer.first then "primary" else "default", busy = busy, actions = { click = h.tap("choose", where .. offer.choice) },
		}))
	end
	table.insert(buttons, ui.button("Reject · not required", { key = "reject", variant = "danger", disabled = busy, actions = { click = h.tap("reject", where) } }))
	table.insert(nodes, ui.node("row", { key = "choices", gap = "sm", wrap = true }, buttons))
	table.insert(nodes, h.write(id, {
		key = "reply", verb = "comment", arg = where, tap = true, busy = busy, title = "Send comment",
		placeholder = if item.kind == "approval" then "Add a condition or a reason (optional)" else "Type a reply", aria = `Reply to: {item.question}`, readonly = busy, below = "more",
	}))
	table.insert(nodes, ready_words(id))
	local work = work_of(vs, item)
	table.insert(nodes, ui.node("row", { key = "more", gap = "sm", wrap = true }, words.nodes(direct_button(h, work, where, busy), snooze_button(vs, id, busy), h.talk_button(`need:{id}`))))
	table.insert(nodes, snooze_row(vs, h, id, "snooze", where, work))
	if vs.notes[id] then
		table.insert(nodes, words.plain(vs.notes[id], "warning"))
	end
	return ui.node("card", { key = `open-{id}` }, { ui.node("col", { key = "in", gap = "md" }, nodes) })
end

--- One item in the list, not opened. While ticking, a tap ticks it.
local function row(vs, item, selected: boolean)
	local ticked = vs.picks[item.id] ~= nil
	local urgent = item.urgency == "urgent"
	return ui.node("card", { key = `row-{item.id}`, selected = selected or ticked, min = { w = 1 }, actions = { click = `{if vs.ticking then "tick" else "open"}={item.id}` } }, {
		ui.node("row", { key = "in", gap = "sm", align = "start" }, {
			ui.node("icon", { name = if not vs.ticking then ICON[item.kind] elseif ticked then "check" else "plus", tone = if ticked then "accent" elseif urgent then "error" else "muted" }),
			ui.node("col", { gap = "xs", grow = 1, basis = 0 }, {
				words.plain(item.question, "strong"),
				ui.text({ ui.span(if urgent then "Urgent · " else "", "error"), ui.span(facts_of(item), "muted") }),
			}),
		}),
	})
end

local function selected_of(vs)
	for _, item in vs.data.open do
		if item.id == vs.selected then
			return item
		end
	end
	return vs.data.open[1]
end

local function open_list(vs, h): any
	local open = vs.data.open
	if #open == 0 and h.offers_start("needs") then
		return ui.node("col", { key = "open" }, {})
	elseif #open == 0 then
		return ui.node("empty", { key = "open", icon = "check", title = "Nothing needs you", text = "New questions appear here by themselves." })
	end
	local current = if vs.ticking then nil else selected_of(vs)
	local rows = {}
	for _, item in open do
		table.insert(rows, if item == current and not h.wide then detail(vs, h, item) else row(vs, item, item == current))
	end
	if not (h.wide and current) then
		return ui.node("col", { key = "open", gap = "sm" }, rows)
	end
	return ui.node("row", { key = "open", gap = "lg", align = "start" }, {
		ui.node("col", { key = "list", gap = "sm", grow = 1, basis = 0 }, rows),
		ui.node("col", { key = "detail", grow = 1, basis = 0, max = { w = "80ch" } }, { detail(vs, h, current) }),
	})
end

--- What a throw to the right says. Nil for a question with answers of its own and none recommended: that one takes a button.
local function best(item): (string?, string?)
	for _, offer in choices(item) do
		if offer.first then
			return offer.choice, if offer.choice == item.accepts then "accept" else `answer “{offer.choice}”`
		end
	end
	return nil
end

--- The one they are at while they goe through them: it stays when something else arrives, and goes at once when it is answered.
local function at_card(vs)
	local function fits(item)
		return not vs.deck[item.id] and not vs.sending[item.id]
	end
	local first, left = nil, 0
	for _, item in vs.data.open do
		if fits(item) then
			left += 1
			if item.id == vs.card then
				first = item
			end
		end
	end
	for _, item in vs.data.open do
		if not first and fits(item) then
			first = item
		end
	end
	vs.card = first and first.id
	return first, left
end

--- One card after the other. Thrown to the right it is accepted, to the left rejected. A drag up or down still scrolls.
local function deck(vs, h): { any }
	local item, left = at_card(vs)
	local stop = ui.button("Back to the list", { key = "deck", icon = "list-checks", actions = { click = "deck" } })
	if not item then
		return { h.head("That is all of them", nil, nil), words.muted(if #vs.data.open > 0 then "What you left for later is still on the list." else "Nothing is left."), ui.node("row", { key = "end" }, { stop }) }
	end
	local where = `{item.id}:{item.version}:`
	local choice, said = best(item)
	return {
		h.head(if left == 1 then "The last one" else `{left} to go`, nil, { stop }),
		words.muted(if choice then `Drag the card right to {said}, left to reject it. Or use the buttons.` else "This one needs your own answer. Drag the card left to reject it."),
		ui.node("col", { key = `throw-{item.id}`, role = "huskyline.throw", max = { w = "80ch" }, actions = { swipe = { left = h.tap("throw", `{where}left`), right = if choice then h.tap("throw", `{where}right`) else nil } } }, { detail(vs, h, item) }),
		ui.node("row", { key = "pass" }, { ui.button("Not now, show the next", { key = "next", icon = "arrow-right", variant = "quiet", actions = { click = `pass={item.id}` } }) }),
	}
end

--- A thing that is not open any more, or not yet again: its words and at most a few buttons.
local function small(key: string, meta: string, style: string, text: string, buttons: { any }?)
	return ui.node("col", { key = key, gap = "xs" }, {
		words.plain(text, "strong"),
		words.plain(meta, style),
		if buttons then ui.node("row", { key = "do", gap = "sm", wrap = true }, buttons) else nil,
	})
end

local function past(item)
	local lines = { words.plain(item.question, "strong"), words.muted(`{item.project} · asked by {item.askedBy}`) }
	local function answered(a, void: boolean)
		local who = if a.via == "page" then "You answered" else `Recorded by the chat “{a.recordedBy}”, in your words`
		table.insert(lines, words.muted(`{who}, {words.when(a.at)}{if void then " · no longer counts, it was asked again" else ""}`))
		table.insert(lines, words.plain(words.dots({ a.choice, a.words }, 2)))
	end
	for _, a in item.earlier do
		answered(a, true)
	end
	if item.answer then
		answered(item.answer, false)
	end
	if item.closed then
		table.insert(lines, words.muted(`Closed by {item.closed.by}, {words.when(item.closed.at)}: {item.closed.reason}`))
	end
	return ui.node("col", { key = item.id, gap = "xs" }, lines)
end

local function map(list, make): { any }
	local made = {}
	for _, item in list do
		table.insert(made, make(item))
	end
	return made
end

--- One that is away until its time.
local function away(h, item)
	return small(item.id, `{item.project} · back {words.when(item.snoozedUntil)}`, "muted", item.question, {
		ui.button("Bring back now", { size = "sm", actions = { click = h.tap("wake", `{item.id}:{item.version}:`) } }),
		ui.button("Reject · not required", { size = "sm", variant = "danger", actions = { click = h.tap("reject", `{item.id}:{item.version}:`) } }),
	})
end

--- A quiet line for each project they put off, which opens what waits there.
local function off_lines(vs, h): ({ any }, { any })
	local lines, rest = {}, {}
	local held = {}
	for i, off_ in vs.data.putOff or {} do
		held[off_.project] = { ui.node("row", { key = "all", gap = "sm" }, { ui.button(`Bring {off_.project} back now`, { key = `back{i}`, size = "sm", busy = vs.sending[off_.project] == true, actions = { click = h.tap("putoff", `{off_.project}|`) } }) }) }
	end
	for _, item in vs.data.snoozed do
		table.insert(held[item.heldBy or ""] or rest, away(h, item))
	end
	for i, off_ in vs.data.putOff or {} do
		local title = if off_.things == 0 then `New {off_.project} things wait until {off_.day}`
			else `{off_.things} {off_.project} {if off_.things == 1 then "thing waits" else "things wait"} until {off_.day}`
		table.insert(lines, h.fold(`off{i}`, title, held[off_.project]))
	end
	return lines, rest
end

function needs.view(vs, h): { any }
	local data = vs.data
	if vs.deck then
		return deck(vs, h)
	end
	local nodes = {}
	local function add(node)
		table.insert(nodes, node)
	end
	local waits = needs.count(vs) or 0
	add(h.head(
		if waits == 0 then "Needs you" else words.count(waits, "thing needs you", "things need you"), nil,
		if #data.open > 1 or vs.ticking then words.nodes(if vs.ticking then nil else ui.button("Go through them", { key = "deck", icon = "arrow-right", actions = { click = "deck" } }), ui.button(if vs.ticking then "Done" else "Select", { key = "select", on = vs.ticking, icon = "list-checks", actions = { click = "ticking" } })) else nil
	))
	if data.problem then
		add(words.plain(data.problem, "error"))
	end
	if (data.undelivered or 0) > 0 then
		add(words.muted(`{words.count(data.undelivered, "answer is", "answers are")} saved and will reach the lead chat when it is open.`))
	end
	if vs.ticking then
		local chips = { ui.button(`All ({#data.open})`, { key = "all", size = "sm", actions = { click = "group=" } }) }
		local seen = {}
		for _, item in data.open do
			seen[item.project] = (seen[item.project] or 0) + 1
			if seen[item.project] == 1 then
				table.insert(chips, item.project)
			end
		end
		for i = 2, #chips do
			local project = chips[i]
			chips[i] = ui.button(`{project} ({seen[project]})`, { key = `group{i}`, size = "sm", actions = { click = `group={project}` } })
		end
		add(ui.node("row", { key = "groups", gap = "xs", wrap = true }, chips))
	end
	local days_off = {}
	for _, work in data.work or {} do
		if work.direct and work.open > 0 then
			table.insert(days_off, all_button(vs, h, work, "clock"))
		end
	end
	if #days_off > 0 and not vs.ticking then
		add(ui.node("row", { key = "days-off", gap = "sm", wrap = true }, days_off))
	end
	add(open_list(vs, h))
	if #data.doing > 0 then
		add(ui.node("row", { key = "being" }, { ui.button(`Being done · {#data.doing}`, { key = "see", icon = "arrow-right", variant = "quiet", actions = { click = "go=requests" } }) }))
	end
	local off_, snoozed = off_lines(vs, h)
	for _, line in off_ do
		add(line)
	end
	for short, text in h.drafts("need-") do
		local id = `need-{short}`
		local item = item_of(vs, id)
		-- Of what they answered already, only words that were not sent with it.
		if not vs.gone[id] and (not item or item.stand) then
			add(small(`left-{id}`, "No longer open. What you typed is kept here.", "warning", vs.asked[id] or "", { words.plain(text), ui.button("Discard", { size = "sm", actions = { click = `discard={id}` } }) }))
		end
	end
	if #snoozed > 0 then
		add(h.fold("snoozed", `Snoozed · {#snoozed}`, snoozed))
	end
	if #data.rejected > 0 then
		add(h.fold("rejected", `Rejected · {#data.rejected}`, map(data.rejected, function(item)
			return small(item.id, words.dots({ item.project, words.when(item.closed.at), item.closed.words }, 3), "muted", item.question, {
				ui.button("Bring back", { size = "sm", actions = { click = h.tap("back", item.id) } }),
			})
		end)))
	end
	if #data.history > 0 then
		add(h.fold("history", "Answered and closed", map(data.history, past)))
	end
	return nodes
end

--- What is ticked, in the order of the list, how much of it can be accepted in one go, and for how much of that the lead asks again.
local function ticked(vs)
	local all, acceptable, asked = {}, {}, 0
	for _, item in vs.data.open do
		local version = vs.picks[item.id]
		if version then
			table.insert(all, { id = item.id, version = version })
			if item.accepts then
				table.insert(acceptable, { id = item.id, version = version })
				asked += if item.confirm then 1 else 0
			end
		end
	end
	return all, acceptable, asked
end

--- What waits for them first, to be answered wherever it is shown. Nil when nothing does.
function needs.first(vs, h): any?
	if not vs.data then
		return nil
	end
	-- One they are writing an answer to stays, whatever more urgent arrives.
	for _, item in vs.data.open do
		if h.typed(item.id) ~= "" then
			return detail(vs, h, item)
		end
	end
	return if vs.data.open[1] then detail(vs, h, vs.data.open[1]) else nil
end

function needs.dock(vs, h): { any }
	if not vs.ticking then
		return {}
	end
	local all, acceptable, asked = ticked(vs)
	if #all == 0 then
		return { words.muted("Tap what you want to answer together.") }
	end
	local own = #all - #acceptable
	local busy = vs.sending.batch == true
	local nodes = {
		words.muted(words.dots({
			`{#all} selected`,
			own > 0 and `{own} {if own == 1 then "needs its" else "need their"} own answer and cannot be accepted here`,
			asked > 0 and `for {asked} the lead asks you once more in the chat`,
		}, 3)),
		ui.node("row", { key = "say", gap = "sm", align = "end" }, words.nodes(
			h.keyboard_down("batch"),
			h.field("batch", { placeholder = "Comment for all (optional)", lines = 6, grow = 1, role = "huskyline.say", readonly = busy, below = "batch", up = 1 })
		)),
		ready_words("batch"),
		ui.node("row", { key = "batch", gap = "sm", wrap = true }, {
			ui.button(`Accept {#acceptable}`, { variant = "primary", busy = busy, disabled = #acceptable == 0, actions = { click = h.tap("batch", "accept:") } }),
			ui.button(`Reject {#all}`, { variant = "danger", disabled = busy, actions = { click = h.tap("batch", "reject:") } }),
			snooze_button(vs, "batch", busy),
		}),
	}
	-- The day work begins again, when all that is ticked is work of one project.
	local work: any = nil
	for i, one in all do
		local its = work_of(vs, item_of(vs, one.id))
		work = if i == 1 or its == work then its else nil
		if not work then
			break
		end
	end
	table.insert(nodes, snooze_row(vs, h, "batch", "batch", "snooze:", work))
	if vs.notes.batch then
		table.insert(nodes, words.plain(vs.notes.batch, "warning"))
	end
	return nodes
end

local function batch(vs, h, action: string, until_: string?)
	local all, acceptable = ticked(vs)
	local items = if action == "accept" then acceptable else all
	if #items == 0 or vs.sending.batch then
		return
	end
	local sent = { action = action, items = items, words = h.typed("batch"), ["until"] = until_ }
	local shape = tern.json.encode(sent)
	if not vs.last_batch or vs.last_batch.shape ~= shape then
		vs.last_batch = { shape = shape, submission = submission(vs, "batch") }
	end
	sent.submission = vs.last_batch.submission
	vs.sending.batch = true
	vs.notes.batch = nil
	h.stop_typing()
	-- They leave with the tap, as one does.
	local ids, picks = {}, table.clone(vs.picks)
	for i, one in items do
		ids[i] = one.id
	end
	leave(vs, h, ids)
	post(h, "/needs/batch", table.clone(sent), if action == "accept" then { id = "batch", version = sent.submission } else nil, function(result, problem, refused)
		vs.sending.batch = nil
		if not result then
			come_back(vs, h, ids)
			vs.picks = picks
			vs.notes.batch = if refused then problem else "Not sent: no connection. Nothing changed. Tap again."
		else
			local missed = if #result.failed > 0 then `{#result.failed} not done: {result.failed[1].error}` else nil
			if #result.done > 0 then
				local verb = if action == "accept" then "Accepted" elseif action == "reject" then "Rejected" else "Snoozed"
				local kept = if sent.words ~= "" then { batch = sent.words } else {}
				h.offer_undo(words.dots({ `{verb} {#result.done}`, result.said, missed }, 3), function()
					undo(h, sent.submission, kept)
				end)
			elseif missed then
				h.toast("error", missed)
			end
			arrived(vs, ids)
			vs.last_batch, vs.picks, vs.ticking = nil, {}, false
			h.clear("batch")
		end
		h.reload("needs")
		h.render()
	end)
end

local function snooze(vs, h, id: string, version: number, until_: string?)
	h.stop_typing()
	local sent = submission(vs, id)
	h.as_owner("/needs/snooze", { id = id, version = version, ["until"] = until_, submission = sent }, function(done, problem)
		if problem then
			vs.notes[id] = `Not done. {problem}`
		elseif until_ then
			leave(vs, h, { id })
			arrived(vs, { id })
			-- What is about the same matter went with it, and they have to see that.
			h.offer_undo(words.dots({ done.said or "Snoozed", done.also and `also “{done.also[1]}”{if #done.also > 1 then ` and {#done.also - 1} more` else ""}` }, 2), function()
				vs.back = id
				undo(h, sent, {})
			end)
		else
			h.toast("success", "Back on the list")
		end
		h.reload("needs")
		h.render()
	end)
end

--- Everything of one project until its working days begin again, also what comes in meanwhile, or all of it back now.
local function put_off(vs, h, project: string, until_: string?)
	if vs.sending[project] then
		return
	end
	h.stop_typing()
	vs.sending[project] = true
	vs.times = nil
	local sent = submission(vs, project)
	h.as_owner("/needs/put-off", { project = project, ["until"] = until_, submission = sent }, function(done, problem)
		vs.sending[project] = nil
		if problem then
			h.toast("error", `Not done. {problem}`)
		elseif until_ then
			h.offer_undo(done.said or "Put off", function()
				undo(h, sent, {})
			end)
		else
			h.toast("success", `{project} is back on the list`)
		end
		h.reload("needs")
		h.render()
	end)
end

--- What was decided with a tap. `arg` holds what was seen at the tap, its version included.
function needs.tap(vs, h, verb: string, arg: string)
	if verb == "batch" then
		local action, until_ = string.match(arg, "^(%a+):(.*)$")
		batch(vs, h, action, if until_ ~= "" then until_ else nil)
		return
	end
	if verb == "back" or verb == "takeback" then
		vs.back = arg
		h.as_owner("/needs/undo", { id = arg }, function(_, problem)
			h.toast(if problem then "error" else "success", problem or "Back on the list")
			h.reload("needs")
		end)
		return
	end
	if verb == "putoff" then
		local project, until_ = string.match(arg, "^([^|]+)|(.*)$")
		if project then
			put_off(vs, h, project, if until_ ~= "" then until_ else nil)
		end
		return
	end
	if verb == "copy" then
		local item = item_of(vs, arg)
		if item and item.draft then
			h.copy(item.draft)
			vs.copied = item.draft
			h.render()
		end
		return
	end
	if verb == "lead" then
		local item = item_of(vs, arg)
		if item then
			h.copy(yes_to(item))
			h.ask("leadOpen", {}, function(opened, problem)
				h.toast(if problem then "error" else "success", problem or `{opened.opened}. The sentence is copied.`)
			end)
		end
		return
	end
	local id, seen, rest = string.match(arg, "^(need%-%x+):(%d+):(.*)$")
	local item = id and item_of(vs, id)
	if not item then
		return
	end
	local version = tonumber(seen) :: number
	if verb == "choose" then
		send(vs, h, item, { version = version, choice = rest })
	elseif verb == "unsay" then
		vs.back = id
		undo(h, rest, if item.answer.words then { [id] = item.answer.words } else {}, id)
	elseif verb == "reject" or (verb == "throw" and rest == "left") then
		send(vs, h, item, { version = version, reject = true })
	elseif verb == "throw" then
		send(vs, h, item, { version = version, choice = best(item) })
	elseif verb == "comment" and h.typed(id) ~= "" then
		send(vs, h, item, { version = version })
	elseif verb == "snooze" then
		snooze(vs, h, id, version, rest)
	elseif verb == "wake" then
		snooze(vs, h, id, version, nil)
	end
end

--- Another tab leads here for this item.
function needs.known(vs, id: string)
	local item = item_of(vs, id)
	if item then
		return { title = item.question, line = words.dots({ item.project, if item.stand then item.stand.says else "Waits for you" }, 2), new = item.stand == nil }
	end
	for _, list in { vs.data.doneToday or {}, vs.data.history or {} } do
		for _, one in list do
			if one.id == id then
				return { title = one.question, line = words.dots({ one.project, "Answered" }, 2) }
			end
		end
	end
	return nil
end

function needs.pick(vs, _h, id: string)
	vs.selected, vs.ticking, vs.deck = id, false, nil
end

--- What only changes the view.
function needs.act(vs, h, verb: string, arg: string)
	if verb == "open" then
		h.stop_typing()
		vs.selected = arg
	elseif verb == "being" then
		vs.being = if vs.being == arg then nil else arg
	elseif verb == "go" then
		h.go(arg)
	elseif verb == "ticking" then
		h.stop_typing()
		vs.ticking = not vs.ticking
		vs.picks = {}
	elseif verb == "deck" then
		h.stop_typing()
		-- Holds the ones they pass over.
		vs.deck, vs.card, vs.ticking = if vs.deck then nil else {}, nil, false
	elseif verb == "pass" and vs.deck then
		h.stop_typing()
		vs.deck[arg] = true
	elseif verb == "times" then
		vs.times = if vs.times == arg then nil else arg
	elseif verb == "tick" then
		local item = item_of(vs, arg)
		vs.picks[arg] = if vs.picks[arg] or not item then nil else item.version
	elseif verb == "group" then
		local items, all = {}, true
		for _, item in vs.data.open do
			if arg == "" or item.project == arg then
				table.insert(items, item)
				all = all and vs.picks[item.id] ~= nil
			end
		end
		for _, item in items do
			vs.picks[item.id] = if all then nil else item.version
		end
	elseif verb == "write" then
		local name, at = string.match(arg, "^([%w%-]+):(%d)$")
		local text = READY[tonumber(at)]
		if text and not vs.sending[name] then
			h.type(name, words.dots({ h.typed(name) }, 1) .. (if h.typed(name) == "" then text else `, {text}`))
		end
	elseif verb == "discard" then
		h.clear(arg)
		vs.pending[arg] = nil
	end
end

function needs.key(vs, h, key): boolean
	local step = if key.name == "down" or key.name == "j" then 1 elseif key.name == "up" or key.name == "k" then -1 else 0
	if step == 0 or vs.deck or not vs.data or #vs.data.open == 0 then
		return false
	end
	local open = vs.data.open
	local at = table.find(open, selected_of(vs)) or 1
	needs.act(vs, h, "open", open[math.clamp(at + step, 1, #open)].id)
	return true
end

return needs
