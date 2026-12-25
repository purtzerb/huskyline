-- "Needs you": what waits for you. The rules are the server's (src/needs.mjs), the same as for the page: an accept never
-- permits a release, and what they did not see as it is now is refused.

local ui = tern.ui
local words = require("./words")

local KIND = { question = "Question", approval = "Approval", todo = "For you to do" }
local ICON = { question = "help", approval = "shield", todo = "list-checks" }
--- Comments that need no keyboard. A tap only writes them into the field; it sends nothing.
local READY = { "old, not needed", "later", "ask me tomorrow" }
local COVERS = { { "changes", "What changes" }, { "risk", "Risk" }, { "tested", "How it was tested" } }
--- An approval takes two taps, and one trembling finger is not two.
local AGAIN_MS = 300

local needs = { id = "needs", label = "Needs", title = "Needs you" }

function needs.new(saved)
	return { pending = (saved and saved.pending) or {}, asked = (saved and saved.asked) or {}, sending = {}, notes = {}, picks = {}, made = 0 }
end

function needs.save(vs)
	return { pending = vs.pending, asked = vs.asked }
end

function needs.count(vs): number?
	-- One they said yes to waits for their word in the lead chat.
	return vs.data and vs.data.count + #vs.data.ready
end

local function item_of(vs, id: string)
	for _, list in { vs.data.open, vs.data.ready, vs.data.snoozed } do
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
	for _, item in vs.data.ready do
		table.insert(shape, `ready {item.id}:{item.version}`)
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

function needs.load(vs, h, done)
	h.ask("needs", {}, function(data, problem)
		if not data then
			done(problem)
			return
		end
		vs.data = data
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
		local arrived = {}
		for _, list in { data.ready, data.history, data.lead } do
			for _, item in list do
				if item.answer and item.answer.submission then
					arrived[item.answer.submission] = true
				end
			end
		end
		for id, pending in vs.pending do
			if arrived[pending.submission] then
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

--- Takes what was just dealt with off the list at once, without waiting for the list to be read again.
local function off(vs, h, ids: { string })
	for i = #vs.data.open, 1, -1 do
		if table.find(ids, vs.data.open[i].id) then
			table.remove(vs.data.open, i)
			vs.data.count -= 1
		end
	end
	vs.times = nil
	settle(vs, h)
end

local function undo(h, sent: string, kept: { [string]: string })
	h.as_owner("/needs/undo", { submission = sent }, function(_, problem)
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
	vs.armed = nil
	h.stop_typing()
	h.as_owner("/needs/answer", {
		id = id, version = answer.version, choice = answer.choice, reject = answer.reject, words = answer.words, submission = answer.submission, undoable = true,
	}, function(_, problem, refused)
		vs.sending[id] = nil
		if problem then
			-- The server said no: nothing waits to be sent. Otherwise the same tap again is the same answer.
			if refused then
				vs.pending[id] = nil
			end
			vs.notes[id] = if refused then problem else "Not sent: no connection. What you wrote is kept. Tap again."
		else
			vs.pending[id] = nil
			off(vs, h, { id })
			if h.typed(id) == answer.words then
				h.clear(id)
			end
			local said = if answer.reject then "Rejected"
				elseif item.kind == "approval" and answer.choice == "Yes" and answer.words == "" then "Confirm it on the Mac, or say yes in the lead chat"
				elseif answer.choice == "Accept" then "Accepted"
				else "Sent"
			h.offer_undo(said, function()
				vs.back = id
				undo(h, answer.submission, if answer.words ~= "" then { [id] = answer.words } else {})
			end)
		end
		h.reload("needs")
		h.render()
	end)
end

local function snooze_times(): { { label: string, until_: string } }
	local now = os.date("*t")
	local function at(days: number, hour: number): string
		return os.date(`%Y-%m-%dT{string.format("%02d", hour)}:00:00`, os.time({ year = now.year, month = now.month, day = now.day + days, hour = 12 })) :: string
	end
	-- Sunday is 1.
	local monday = (9 - now.wday) % 7
	local times = { { label = "1 hour", until_ = os.date("%Y-%m-%dT%H:%M:%S", os.time() + 3600) } }
	if now.hour < 17 then
		table.insert(times, { label = "This evening", until_ = at(0, 18) })
	end
	table.insert(times, { label = "Tomorrow", until_ = at(1, 8) })
	table.insert(times, { label = "Next week", until_ = at(if monday == 0 then 7 else monday, 8) })
	return times
end

--- The button that shows the times, and the times while they show. `where` starts what each of them sends.
local function snooze_button(vs, name: string, busy: boolean)
	return ui.button("Snooze", { key = "snooze", icon = "clock", on = vs.times == name, disabled = busy, actions = { click = `times={name}` } })
end
local function snooze_row(vs, h, name: string, verb: string, where: string)
	if vs.times ~= name then
		return nil
	end
	local buttons = {}
	for i, time in snooze_times() do
		table.insert(buttons, ui.button(time.label, { key = `time{i}`, actions = { click = h.tap(verb, where .. time.until_) } }))
	end
	return ui.node("row", { key = "times", gap = "sm", wrap = true }, buttons)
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

--- They has said yes here, and one thing is left: the same in the lead chat. Everything they can still do stands on the card.
local function ready_card(vs, h, item)
	local where = `{item.id}:{item.version}:`
	local busy = vs.sending[item.id] == true
	return ui.node("card", { key = `ready-{item.id}`, tone = "warning" }, { ui.node("col", { key = "in", gap = "md" }, words.nodes(
		ui.node("text", { key = "question", spans = { ui.span(item.question, "title") } }),
		words.plain(item.background),
		ui.node("row", { key = "said", gap = "sm", align = "center" }, {
			words.muted(`You said yes {words.when(item.answer.at)}`),
			ui.button("Change", { key = "change", size = "sm", variant = "quiet", disabled = busy, actions = { click = h.tap("back", item.id) } }),
		}),
		words.plain("One step is left. Write this in the lead chat:"),
		words.plain(yes_to(item), "strong"),
		ui.node("row", { key = "do", gap = "sm", wrap = true }, {
			ui.button("Copy and open the lead chat", { key = "lead", variant = "primary", icon = "sparkle", actions = { click = h.tap("lead", item.id) } }),
			ui.button("Reject · not required", { key = "reject", variant = "danger", busy = busy, actions = { click = h.tap("reject", where) } }),
		}),
		h.fold(`ready-{item.id}`, "What your yes covers", { covers(item), technical(item) }),
		if vs.notes[item.id] then words.plain(vs.notes[item.id], "warning") else nil
	)) })
end

local function detail(vs, h, item)
	local id = item.id
	local busy = vs.sending[id] == true
	local where = `{id}:{item.version}:`
	local nodes = {
		ui.node("text", { key = "question", spans = { ui.span(item.question, "title") } }),
		ui.text({ ui.span(if item.urgency == "urgent" then "Urgent · " else "", "error strong"), ui.span(facts_of(item), "muted") }),
		words.plain(item.background),
	}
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
	note(if item.kind == "approval" then "At the Mac, Accept asks for your fingerprint or password, and then it counts. From the phone, one step is left: a yes in the lead chat." else nil, "muted")
	note(if item.doable then "Accept: the lead starts on it." else nil, "muted")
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
		local armed = vs.armed == where .. offer.choice
		table.insert(buttons, ui.button(if armed then "Tap again if you are ready" else offer.label, {
			key = `choice{i}`, variant = if offer.first then "primary" else "default", busy = busy, actions = { click = h.tap("choose", where .. offer.choice) },
		}))
	end
	table.insert(buttons, ui.button("Reject · not required", { key = "reject", variant = "danger", disabled = busy, actions = { click = h.tap("reject", where) } }))
	table.insert(nodes, ui.node("row", { key = "choices", gap = "sm", wrap = true }, buttons))
	table.insert(nodes, h.field(id, {
		placeholder = if item.kind == "approval" then "Add a condition or a reason (optional)" else "Type a reply", aria = `Reply to: {item.question}`, readonly = busy, below = "more",
	}))
	table.insert(nodes, ready_words(id))
	table.insert(nodes, ui.node("row", { key = "more", gap = "sm", wrap = true }, {
		ui.button("Send comment", { icon = "send", disabled = if busy then true elseif h.typed(id) == "" then "Write a comment first" else false, actions = { click = h.tap("comment", where) } }),
		snooze_button(vs, id, busy),
	}))
	table.insert(nodes, snooze_row(vs, h, id, "snooze", where))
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
	if #open == 0 and (#vs.data.ready > 0 or h.offers_start("needs")) then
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
		ui.node("col", { key = `throw-{item.id}`, max = { w = "80ch" }, actions = { swipe = { left = h.tap("throw", `{where}left`), right = if choice then h.tap("throw", `{where}right`) else nil } } }, { detail(vs, h, item) }),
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
	if data.undelivered > 0 then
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
	for _, item in data.ready do
		add(ready_card(vs, h, item))
	end
	add(open_list(vs, h))
	for short, text in h.drafts("need-") do
		local id = `need-{short}`
		if not item_of(vs, id) then
			add(small(`left-{id}`, "No longer open. What you typed is kept here.", "warning", vs.asked[id] or "", { words.plain(text), ui.button("Discard", { size = "sm", actions = { click = `discard={id}` } }) }))
		end
	end
	if #data.lead > 0 then
		add(ui.node("col", { key = "lead", gap = "md" }, { ui.rule("With the lead"), table.unpack(map(data.lead, function(item)
			return small(item.id, if item.done then `{item.project} · Done: {item.done.note}` else `{item.project} · Lead is on it`, if item.done then "muted" else "accent", item.question)
		end)) }))
	end
	if #data.snoozed > 0 then
		add(h.fold("snoozed", `Snoozed · {#data.snoozed}`, map(data.snoozed, function(item)
			return small(item.id, `{item.project} · back {words.when(item.snoozedUntil)}`, "muted", item.question, {
				ui.button("Bring back now", { size = "sm", actions = { click = h.tap("wake", `{item.id}:{item.version}:`) } }),
				ui.button("Reject · not required", { size = "sm", variant = "danger", actions = { click = h.tap("reject", `{item.id}:{item.version}:`) } }),
			})
		end)))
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

--- What is ticked, in the order of the list, and how much of it can be accepted in one go.
local function ticked(vs)
	local all, acceptable, approvals = {}, {}, 0
	for _, item in vs.data.open do
		local version = vs.picks[item.id]
		if version then
			table.insert(all, { id = item.id, version = version })
			if item.accepts then
				table.insert(acceptable, { id = item.id, version = version })
				approvals += if item.kind == "approval" then 1 else 0
			end
		end
	end
	return all, acceptable, approvals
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
	if vs.data.ready[1] then
		return ready_card(vs, h, vs.data.ready[1])
	end
	return if vs.data.open[1] then detail(vs, h, vs.data.open[1]) else nil
end

function needs.dock(vs, h): { any }
	if not vs.ticking then
		return {}
	end
	local all, acceptable, approvals = ticked(vs)
	if #all == 0 then
		return { words.muted("Tap what you want to answer together.") }
	end
	local own = #all - #acceptable
	local said = h.typed("batch") ~= ""
	local busy = vs.sending.batch == true
	local nodes = {
		words.muted(words.dots({
			`{#all} selected`,
			own > 0 and `{own} {if own == 1 then "needs its" else "need their"} own answer and cannot be accepted here`,
			approvals > 0 and (if said then "With a comment, an approval goes to the lead as your condition and is not listed as ready" else "Accept only marks approvals ready: you confirm in the lead chat"),
		}, 3)),
		h.field("batch", { placeholder = "Comment for all (optional)", lines = 4, readonly = busy, below = "batch" }),
		ready_words("batch"),
		ui.node("row", { key = "batch", gap = "sm", wrap = true }, {
			ui.button(if vs.armed == "batch" then `Tap again to mark {approvals} ready` else `Accept {#acceptable}`, { variant = "primary", busy = busy, disabled = #acceptable == 0, actions = { click = h.tap("batch", "accept:") } }),
			ui.button(`Reject {#all}`, { variant = "danger", disabled = busy, actions = { click = h.tap("batch", "reject:") } }),
			snooze_button(vs, "batch", busy),
		}),
	}
	table.insert(nodes, snooze_row(vs, h, "batch", "batch", "snooze:"))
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
	h.as_owner("/needs/batch", sent, function(result, problem, refused)
		vs.sending.batch = nil
		if not result then
			vs.notes.batch = if refused then problem else "Not sent: no connection. Nothing changed. Tap again."
		else
			local missed = if #result.failed > 0 then `{#result.failed} not done: {result.failed[1].error}` else nil
			if #result.done > 0 then
				local verb = if action == "accept" then "Accepted" elseif action == "reject" then "Rejected" else "Snoozed"
				local kept = if sent.words ~= "" then { batch = sent.words } else {}
				h.offer_undo(words.dots({ `{verb} {#result.done}`, missed }, 2), function()
					undo(h, sent.submission, kept)
				end)
			elseif missed then
				h.toast("error", missed)
			end
			off(vs, h, result.done)
			vs.last_batch, vs.picks, vs.ticking = nil, {}, false
			h.clear("batch")
		end
		h.reload("needs")
		h.render()
	end)
end

--- The second tap on the same button, not too soon after the first.
local function twice(vs, what: string): boolean
	if vs.armed ~= what then
		vs.armed, vs.armed_at = what, tern.now()
		return false
	end
	if tern.now() - vs.armed_at < AGAIN_MS then
		return false
	end
	vs.armed = nil
	return true
end

local function snooze(vs, h, id: string, version: number, until_: string?)
	h.stop_typing()
	h.as_owner("/needs/snooze", { id = id, version = version, ["until"] = until_ }, function(_, problem)
		if problem then
			vs.notes[id] = `Not done. {problem}`
		else
			off(vs, h, { id })
			h.toast("success", if until_ then "Snoozed" else "Back on the list")
		end
		h.reload("needs")
		h.render()
	end)
end

--- What was decided with a tap. `arg` holds what was seen at the tap, its version included.
function needs.tap(vs, h, verb: string, arg: string)
	if verb == "batch" then
		local action, until_ = string.match(arg, "^(%a+):(.*)$")
		local _, _, approvals = ticked(vs)
		if action == "accept" and approvals > 0 and not twice(vs, "batch") then
			return
		end
		batch(vs, h, action, if until_ ~= "" then until_ else nil)
		return
	end
	if verb == "back" then
		vs.back = arg
		h.as_owner("/needs/undo", { id = arg }, function(_, problem)
			h.toast(if problem then "error" else "success", problem or "Back on the list")
			h.reload("needs")
		end)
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
		for _, item in vs.data.ready do
			if item.id == arg then
				h.copy(yes_to(item))
				h.ask("leadOpen", {}, function(opened, problem)
					h.toast(if problem then "error" else "success", problem or `{opened.opened}. The sentence is copied.`)
				end)
			end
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
		if item.kind == "approval" and not twice(vs, arg) then
			return
		end
		send(vs, h, item, { version = version, choice = rest })
	elseif verb == "reject" or (verb == "throw" and rest == "left") then
		send(vs, h, item, { version = version, reject = true })
	elseif verb == "throw" then
		-- An approval needs no second time here: a throw is not a trembling finger, and it only becomes ready.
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
function needs.pick(vs, _h, id: string)
	vs.selected, vs.ticking, vs.deck = id, false, nil
end

--- What only changes the view.
function needs.act(vs, h, verb: string, arg: string)
	vs.armed = nil
	if verb == "open" then
		h.stop_typing()
		vs.selected = arg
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
