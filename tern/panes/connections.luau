-- "Connections": the first hour of somebody new, and later what Huskyline may read. It looks around, offers what it found, and
-- then asks one thing at a time. The server decides what comes when (`/first/…`, behind the key, as it names people).

local ui = tern.ui
local rows = require("./rows")
local words = require("./words")

local FACTS = { { "reads", "It reads" }, { "youGet", "You get" }, { "never", "It never" }, { "cost", "It takes" } }
--- These two are somebody's account, and it is checked whose.
local NAMED = { claude = true, google = true }
--- Reading weeks of mail takes its time.
local LONG_MS = 600_000
--- What the memory may hold notes from.
local REMEMBERED = { mail = true, calendar = true, chats = true, code = true }
--- With one of these the memory has something to learn from.
local LEARNS = { mail = true, calendar = true, chats = true }

--- What came from the server cannot be cloned.
local function copy_of(from: any): any
	local to = {}
	for name, value in from do
		to[name] = value
	end
	return to
end

local connections = { id = "first", behind = "system", label = "Connections", title = "Connections" }

function connections.new()
	return { out = {} }
end

local function took(vs, h)
	return function(data, problem)
		vs.busy = nil
		if data then
			-- The last answer: what now stands there first, and not the long page of all that may be read.
			vs.finished = vs.finished or (vs.data ~= nil and vs.data.step == "questions" and data.step == "done")
			vs.data, vs.trouble = data, nil
			h.starts_again()
		else
			vs.trouble = problem
			-- What they saw is not what stands there any more.
			h.reload("first")
		end
		h.render()
	end
end

function connections.load(vs, h, done)
	h.as_owner("/owner/sources", {}, function(answer)
		if type(answer) == "table" and type(answer.sources) == "table" and not vs.switching then
			vs.sources, vs.broken = answer.sources, answer.broken == true
			h.render()
		end
	end)
	h.as_owner("/first/view", {}, function(data, problem)
		-- What a tap brings is newer than a reading that began before it.
		if data and not vs.busy then
			vs.data = data
		end
		done(problem)
	end)
end

--- The first screen without an answer, or the one they went back to.
local function screen_of(vs): (any?, number)
	local screens = vs.data.screens
	for i, screen in screens do
		if screen.id == vs.at then
			return screen, i
		end
	end
	for i, screen in screens do
		if not screen.answer then
			return screen, i
		end
	end
	return nil, #screens + 1
end

--- Leaves nothing half changed when they go to another one.
local function forget(vs, h)
	vs.edit, vs.out, vs.trouble = nil, {}, nil
	for name in h.drafts("first-") do
		h.clear(`first-{name}`)
	end
end

local function step(title: string, text: string, nodes: { any }): any
	return ui.node("col", { key = "step", gap = "md", max = { w = "80ch" } }, {
		ui.node("text", { key = "title", spans = { ui.span(title, "title") } }), words.muted(text), table.unpack(nodes),
	})
end

local function look(vs, h): any
	local work = vs.data.work[1]
	return step("Let me look around first", "I check which programs you use and where your work is. Nothing is changed, and nothing leaves this Mac.", {
		h.field("first-work", { one = true, placeholder = work or "A folder with your work, if you know one" }),
		ui.node("row", { key = "do", gap = "sm", wrap = true }, {
			ui.button("Look around", { key = "look", variant = "primary", busy = vs.busy == "look", actions = { click = h.tap("look") } }),
			ui.button("I'll set it up myself", { key = "leave", variant = "quiet", disabled = vs.busy ~= nil, actions = { click = h.tap("leave") } }),
		}),
	})
end

local function facts(one): any
	local rows = {}
	for _, fact in FACTS do
		if one[fact[1]] then
			table.insert(rows, { fact[2], one[fact[1]] })
		end
	end
	return ui.kv(rows)
end

local function trouble(one): any
	if not one then
		return nil
	end
	local lines = { words.plain(one.what, "warning") }
	for i, todo in one.steps or {} do
		table.insert(lines, words.plain(`{i}. {todo}`))
	end
	return ui.node("col", { key = "trouble", gap = "xs" }, lines)
end

--- One way to get at their mail or calendar. None is chosen for them, and what is risky about it stands right over its button.
local function way(vs, h, offer, one): any
	local at = `{offer.id}:{one.id}`
	local chosen = offer.on and offer.way == one.id
	local open = vs.way == at
	local nodes = {
		words.plain(one.name, "strong"),
		words.muted(words.dots({ one.needs, if one.onMac then "Only on the Mac itself" else nil, if one.cost then `Takes {one.cost}` else nil }, 3)),
	}
	if one.warning then
		table.insert(nodes, ui.node("card", { key = "warning", tone = "warning" }, { ui.node("row", { key = "in", gap = "sm", align = "start" }, { ui.node("icon", { name = "shield-alert", tone = "warning" }), ui.node("col", { key = "text", grow = 1, basis = 0 }, { words.plain(one.warning, "warning strong") }) }) }))
	end
	if chosen then
		table.insert(nodes, ui.node("row", { key = "do" }, { ui.badge("In use", "success") }))
	elseif open and NAMED[one.id] then
		table.insert(nodes, h.field("first-address", { one = true, placeholder = "Your address there, so that I can check whose it is" }))
		table.insert(nodes, ui.node("row", { key = "do" }, { ui.button("Use it", { key = "use", variant = "primary", busy = vs.busy == offer.id, disabled = if string.find(h.typed("first-address"), "^%S+@%S+%.%S+$") then false else "Write the address first", actions = { click = h.tap("way", `{at}:{offer.version}`) } }) }))
	else
		table.insert(nodes, ui.node("row", { key = "do" }, { ui.button("Use this one", { key = "pick", disabled = vs.busy ~= nil, actions = { click = if NAMED[one.id] then `way={at}` else h.tap("way", `{at}:{offer.version}`) } }) }))
	end
	return ui.node("card", { key = `way-{one.id}`, selected = chosen, min = { w = 1 } }, { ui.node("col", { key = "in", gap = "sm" }, nodes) })
end

local function offer_card(vs, h, offer): any
	local ways = {}
	for i, one in offer.ways or {} do
		ways[i] = way(vs, h, offer, one)
	end
	return ui.node("card", { key = `offer-{offer.id}`, min = { w = 1 } }, { ui.node("col", { key = "in", gap = "sm" }, words.nodes(
		ui.node("row", { key = "top", gap = "sm", align = "center" }, words.nodes(
			ui.node("col", { key = "name", gap = "xs", grow = 1, basis = 0 }, words.nodes(words.plain(offer.name, "strong"), if offer.seen then words.muted(offer.seen) else nil)),
			if offer.on then ui.button("Stop", { key = "off", size = "sm", disabled = vs.busy ~= nil, actions = { click = h.tap("off", offer.id) } })
				elseif #ways == 0 and not offer.forAgents and not offer.connect then ui.button("Allow", { key = "on", variant = "primary", size = "sm", busy = vs.busy == offer.id, disabled = vs.busy ~= nil and vs.busy ~= offer.id, actions = { click = h.tap("on", `{offer.id}:{offer.version}`) } })
				else nil,
			if offer.on then ui.badge("Allowed", "success") else nil
		)),
		if offer.on and REMEMBERED[offer.id] then ui.node("row", { key = "forget" }, { ui.button("Stop and forget", { key = "forget", size = "sm", variant = "quiet", icon = "trash", disabled = vs.busy ~= nil, actions = { click = h.tap("forget", offer.id) } }) }) else nil,
		facts(offer),
		if offer.names and #offer.names > 0 then h.fold(`first-names-{offer.id}`, `{words.count(#offer.names, "folder", "folders")} found`, { words.plain(table.concat(offer.names, "\n")) }) else nil,
		if offer.company then words.muted("Company mail? Ask your company first whether an AI may read it.") else nil,
		if offer.connect then words.muted("This one has to be connected in Claude first. Ask the lead to show you how.") else nil,
		trouble(offer.trouble),
		if #ways > 0 then ui.node("col", { key = "ways", gap = "sm" }, ways) else nil
	)) })
end

local function offers(vs, h): { any }
	local nodes, own = {}, {}
	for _, offer in vs.data.offers do
		table.insert(if offer.forAgents then own else nodes, offer_card(vs, h, offer))
	end
	if #own > 0 then
		table.insert(nodes, h.fold("first-agents", `Your agents can use {words.count(#own, "more thing", "more things")} as they do today`, own))
	end
	return nodes
end

local function choose(vs, h): any
	local on = 0
	for _, offer in vs.data.offers do
		on += if offer.on then 1 else 0
	end
	local nodes = offers(vs, h)
	table.insert(nodes, ui.node("row", { key = "go", gap = "sm", wrap = true }, {
		ui.button("Continue", { key = "prepare", variant = "primary", busy = vs.busy == "prepare", disabled = if vs.busy and vs.busy ~= "prepare" then "Something is being saved" else on == 0 and "Allow one thing first, or skip it all", actions = { click = h.tap("prepare") } }),
		ui.button("Skip it all", { key = "leave", variant = "quiet", disabled = vs.busy ~= nil, actions = { click = h.tap("leave") } }),
	}))
	return step("What may I read?", "Nothing is read until you allow it, one item at a time. You can stop any of it later.", nodes)
end

--- What is proposed, or what they made of it before.
local function value_of(screen): any
	return screen.answer and screen.answer.value or screen.value
end

--- A line of a list, which they can take out while they change it.
local function entry(vs, one, title: string, about: string?, fields: any?): any
	local out = vs.out[one.id]
	return ui.node("card", { key = `e-{one.id}`, min = { w = 1 } }, { ui.node("row", { key = "in", gap = "sm", align = "center" }, words.nodes(
		ui.node("col", { key = "text", gap = "xs", grow = 1, basis = 0 }, if fields and not out then fields else words.nodes(
			ui.text({ ui.span(title, if out then "muted" else "strong") }), if about and not out then words.muted(about) else nil
		)),
		if vs.edit then ui.button(if out then "Keep it" else "Leave out", { key = "out", size = "sm", disabled = vs.busy ~= nil, actions = { click = `out={one.id}` } }) else nil
	)) })
end

local SHOW: { [string]: (vs: any, h: any, value: any) -> { any } } = {
	projects = function(vs, h, value)
		local nodes = {}
		for i, p in value do
			nodes[i] = entry(vs, p, p.name, words.dots({ p.about, p.why and p.why[1] }, 2), vs.edit and {
				h.field(`first-name-{p.id}`, { one = true, placeholder = "Its name" }), h.field(`first-about-{p.id}`, { one = true, placeholder = "What it is, in one sentence" }),
			})
			local found = p.details or {}
			local rows = { { "Folders", table.concat(found.folders or {}, "\n") } }
			if type(found.domain) == "string" then
				table.insert(rows, { "Website", found.domain })
			end
			if #(found.branches or {}) == 0 and vs.edit then
				rows = {}
			end
			if not vs.edit then
				nodes[i] = ui.node("col", { key = `p-{p.id}`, gap = "xs" }, { nodes[i], h.fold(`first-{p.id}`, "Where it is", { ui.kv(rows) }) })
			end
		end
		return nodes
	end,
	trust = function(_, _, value)
		local rows = {}
		for project, level in value do
			table.insert(rows, { project, if level == "ask" then "I ask you each time" else "I prepare it, and you say yes" })
		end
		table.sort(rows, function(a, b)
			return a[1] < b[1]
		end)
		return { ui.kv(rows), words.muted("You can give more freedom later, in Permissions, once you have seen how it works.") }
	end,
	people = function(vs, _, value)
		local nodes = {}
		for i, p in value do
			nodes[i] = entry(vs, p, p.name, words.dots({ p.address, p.why }, 2))
		end
		return nodes
	end,
	quiet = function(vs, h, value)
		if not vs.edit then
			return { words.plain(`From {words.oclock(value.from)} to {words.oclock(value.to)}`, "strong"), words.muted("During these hours nothing interrupts you, unless something is broken for your customers.") }
		end
		return { ui.node("row", { key = "hours", gap = "sm", align = "center" }, {
			words.plain("From"), h.field("first-from", { one = true, placeholder = "10:00 PM", grow = 1 }), words.plain("to"), h.field("first-to", { one = true, placeholder = "8:00 AM", grow = 1 }),
		}) }
	end,
	todos = function(vs, _, value)
		local nodes = {}
		for i, one in value do
			nodes[i] = entry(vs, one, one.text, words.dots({ one.project, one.why }, 2))
		end
		return nodes
	end,
}

local function question(vs, h, screen, i: number): any
	local value = value_of(screen)
	local busy = vs.busy == screen.id
	local at = `{screen.id}:{screen.version}`
	local nodes = SHOW[screen.id](vs, h, value)
	table.insert(nodes, ui.node("row", { key = "do", gap = "sm", wrap = true }, words.nodes(
		ui.button(if vs.edit then "Save" else "That is right", { key = "right", variant = "primary", icon = "check", busy = busy, actions = { click = h.tap("right", at) } }),
		if vs.edit then ui.button("Cancel", { key = "cancel", disabled = busy, actions = { click = "edit" } })
			-- Here more freedom is never given, and less than asking there is not.
			elseif screen.id ~= "trust" then ui.button("Change", { key = "change", disabled = busy, actions = { click = "edit" } })
			else nil,
		ui.button("Skip", { key = "skip", variant = "quiet", disabled = busy, actions = { click = h.tap("skip", at) } }),
		if i > 1 then ui.button("Back", { key = "back", variant = "quiet", icon = "arrow-left", disabled = busy, actions = { click = `at={vs.data.screens[i - 1].id}` } }) else nil
	)))
	return step(screen.ask, words.dots({ `{i} of {#vs.data.screens}`, screen.why }, 2), nodes)
end

--- What stands in their calendar for the next days, as the first thing they get for it.
local function coming(data): any?
	local list = {}
	for i, one in data.coming or {} do
		list[i] = rows.row(`c{i}`, one.what, "", words.dots({ one.when, one.where, if one.who and #one.who > 0 then `with {table.concat(one.who, ", ")}` else nil }, 3))
	end
	return if #list > 0 then ui.node("col", { key = "coming", gap = "md", max = { w = "80ch" } }, { ui.rule("Coming up"), table.unpack(list) }) else nil
end

--- What is read today by somebody who never needed the first run: each with where it stands, and one button.
local function connected(vs, h): any?
	local list = {}
	for i, one in vs.sources or {} do
		local state = if not one.on then (if vs.broken then "Not read" else "Stopped. Nothing is read from there")
			elseif one.fixed then "Your agents work in it"
			elseif one.late then `Not read since {words.when(one.okAt)}. The lead is seeing to it`
			elseif one.okAt then `Read {words.ago(one.okAt)}`
			else nil
		list[i] = rows.row(`s{i}`, words.dots({ one.name, one.who }, 2), "", words.dots({ one.project, state, one.note }, 3), if one.fixed then nil else {
			ui.button(if one.on then "Stop" else "Start again", { key = "switch", size = "sm", busy = vs.switching == one.key, disabled = vs.switching ~= nil and vs.switching ~= one.key, actions = { click = h.tap("source", `{if one.on then "off" else "on"}:{one.key}`) } }),
		})
	end
	if vs.broken then
		table.insert(list, 1, words.plain("The file that holds what you stopped is damaged. To be safe nothing is read. Press Start again for anything you want read.", "warning"))
	end
	return if #list > 0 then step("Connected today", "This is read for you. Stop ends it at once, including what is being read right now. Start again also reads what came in in the meantime.", list) else nil
end

--- All is said. What they answered can be looked at again, and what is read can be stopped.
local function settled(vs, h): { any }
	local nodes, answers = {}, {}
	for _, screen in vs.data.screens do
		table.insert(answers, ui.node("card", { key = `a-{screen.id}`, min = { w = 1 }, actions = { click = `at={screen.id}` } }, { ui.node("row", { key = "in", gap = "sm" }, {
			ui.node("col", { key = "ask", grow = 1, basis = 0 }, { words.plain(screen.ask) }),
			words.muted(if not screen.answer then "Not answered" elseif screen.answer.skipped then "Skipped" else "Answered"),
		}) }))
	end
	if #vs.data.offers > 0 then
		table.insert(nodes, step("What I may read", "Each is separate. Stop one, and anything from it not yet confirmed goes too.", offers(vs, h)))
		table.insert(nodes, h.fold("first-answers", `What you told me · {#answers}`, answers))
	end
	local today = #vs.data.offers == 0 and connected(vs, h)
	if today then
		return { today }
	end
	table.insert(nodes, ui.node("row", { key = "again" }, { ui.button(if #vs.data.offers > 0 then "Look around again" else "Look around", { key = "look", busy = vs.busy == "look", actions = { click = h.tap("look") } }) }))
	return nodes
end

function connections.view(vs, h): { any }
	local data = vs.data
	local nodes = { h.head("Connections") }
	if vs.trouble then
		table.insert(nodes, words.plain(vs.trouble, "warning"))
	end
	local screen, i = screen_of(vs)
	if type(data.busy) == "table" then
		table.insert(nodes, ui.node("col", { key = "busy", gap = "sm", max = { w = "80ch" } }, words.nodes(
			ui.node("shimmer", { key = "text", text = if data.busy.of then `{data.busy.text}, {data.busy.done or 0} of {data.busy.of}` else `{data.busy.text}…` }),
			if data.busy.of then ui.progress((data.busy.done or 0) / math.max(1, data.busy.of)) else nil
		)))
	elseif screen and not vs.offers and (vs.at or data.step == "questions") then
		table.insert(nodes, question(vs, h, screen, i))
	elseif vs.finished and data.step == "done" then
		local learns = false
		for _, offer in data.offers do
			learns = learns or (offer.on and LEARNS[offer.id] == true)
		end
		table.insert(nodes, step("Done", "Everything you allowed is set up. Nothing starts by itself.", {
			ui.node("row", { key = "do", gap = "sm", wrap = true }, {
				ui.button(if learns then "Choose what I remember" else "Go to your list", { key = "next", variant = "primary", actions = { click = if learns then "leave=memory" else "leave=todos" } }),
				ui.button("See what I may read", { key = "all", variant = "quiet", actions = { click = "all" } }),
			}),
		}))
	elseif data.step == "look" then
		table.insert(nodes, look(vs, h))
	elseif data.step == "choose" then
		table.insert(nodes, choose(vs, h))
	else
		local soon = coming(data)
		if soon then
			table.insert(nodes, soon)
		end
		for _, node in settled(vs, h) do
			table.insert(nodes, node)
		end
	end
	return nodes
end

--- What they made of a proposal. Nil, and why, when it cannot be right.
local function changed(vs, h, screen): (any?, string?)
	local value = value_of(screen)
	if screen.id == "trust" then
		return value
	elseif screen.id == "quiet" then
		if not vs.edit then
			return value
		end
		local quiet = { from = words.time24(h.typed("first-from")), to = words.time24(h.typed("first-to")) }
		for _, at in quiet do
			local hour, minute = string.match(at, "^(%d%d?):(%d%d)$")
			if not hour or tonumber(hour) :: number > 23 or tonumber(minute) :: number > 59 then
				return nil, "Write the time as 22:00."
			end
		end
		return quiet
	end
	local kept = {}
	for _, one in value do
		if vs.out[one.id] then
			continue
		end
		local copy = copy_of(one)
		if screen.id == "projects" then
			if vs.edit then
				copy.name, copy.about = h.typed(`first-name-{one.id}`), h.typed(`first-about-{one.id}`)
				if copy.name == "" then
					return nil, "Every project needs a name. Or leave it out."
				end
			end
			copy.why = tern.json.array(one.why or {})
			copy.details = copy_of(one.details or {})
			for _, list in { "folders", "branches" } do
				copy.details[list] = tern.json.array(copy.details[list] or {})
			end
		end
		table.insert(kept, copy)
	end
	return tern.json.array(kept)
end

--- Starts or stops one thing that is read. Stopping can be taken back, and what was noted from it stays.
local function switch(vs, h, key: string, on: boolean, after: (() -> ())?)
	vs.switching = key
	h.as_owner("/owner/source", { key = key, on = on }, function(answer, problem)
		vs.switching = nil
		if answer then
			vs.sources, vs.broken = answer.sources, answer.broken == true
			if after then
				after()
			end
		else
			h.toast("error", problem)
		end
		h.render()
	end)
end

function connections.tap(vs, h, verb: string, arg: string)
	if verb == "source" then
		local to, key = string.match(arg, "^(%a+):(.+)$")
		if key and not vs.switching then
			switch(vs, h, key, to == "on", if to == "on" then nil else function()
				h.offer_undo("Stopped. What was noted from it stays", function()
					switch(vs, h, key, true)
				end)
			end)
		end
		return
	end
	if vs.busy or not vs.data then
		return
	end
	local function send(busy: string, action: string, body: any)
		vs.busy, vs.trouble = busy, nil
		h.as_owner(`/first/{action}`, body, took(vs, h), LONG_MS)
		-- How far it is stands in the reading, not in the answer.
		h.render()
	end
	if verb == "look" then
		local typed = h.typed("first-work")
		send("look", "look", { work = tern.json.array(if typed ~= "" then { typed } else vs.data.work) })
	elseif verb == "leave" or verb == "prepare" then
		vs.at = nil
		send(verb, verb, {})
	elseif verb == "forget" then
		local name = arg
		for _, offer in vs.data.offers do
			name = if offer.id == arg then offer.name else name
		end
		h.confirm(`Stop reading “{name}” and forget what came from it?`, "Every note the memory took from it goes. This cannot be undone.", "Stop and forget", function()
			vs.busy = arg
			h.as_owner("/first/memory", { ["do"] = "forget", source = arg }, function(answer, problem)
				vs.busy = nil
				if answer then
					h.toast("success", if (answer.forgotten or 0) > 0 then `Forgotten: {words.count(answer.forgotten, "note", "notes")}` else "Stopped. There was nothing to forget.")
				else
					vs.trouble = problem
				end
				h.reload("first")
				h.render()
			end, LONG_MS)
		end)
	elseif verb == "off" then
		send(arg, "allow", { id = arg, on = false })
	elseif verb == "on" then
		local id, version = string.match(arg, "^([%w%-]+):(%w+)$")
		send(id, "allow", { id = id, on = true, version = version })
	elseif verb == "way" then
		local id, which, version = string.match(arg, "^([%w%-]+):([%w%-]+):(%w+)$")
		local one
		for _, offer in vs.data.offers do
			for _, w in if offer.id == id then offer.ways or {} else {} do
				one = if w.id == which then w else one
			end
		end
		if not one then
			return
		end
		local function use()
			send(id, "allow", { id = id, on = true, way = which, version = version, address = if NAMED[which] then h.typed("first-address") else nil })
			vs.way = nil
			h.clear("first-address")
		end
		if one.warning then
			h.confirm(`Use “{one.name}”?`, one.warning, "Yes, use it", use)
		else
			use()
		end
	elseif verb == "right" or verb == "skip" then
		local id, version = string.match(arg, "^(%a+):(%w+)$")
		local screen = screen_of(vs)
		if not screen or screen.id ~= id then
			return
		end
		local body: any = { id = id, version = version, skip = true }
		if verb == "right" then
			local value, wrong = changed(vs, h, screen)
			if not value then
				vs.trouble = wrong
				return
			end
			body = { id = id, version = version, value = value }
		end
		vs.busy, vs.trouble = id, nil
		-- Whoever gives a project more freedom has to be them.
		body.client = h.hand()
		h.as_owner("/first/answer", body, function(data, problem)
			took(vs, h)(data, problem)
			if data then
				vs.at = nil
				forget(vs, h)
				h.render()
			end
		end)
	end
end

function connections.act(vs, h, verb: string, arg: string)
	if verb == "way" then
		h.clear("first-address")
		vs.way = arg
	elseif verb == "at" then
		forget(vs, h)
		vs.offers = nil
		vs.at = arg
	elseif verb == "all" then
		vs.finished = nil
	elseif verb == "leave" then
		vs.finished = nil
		h.go(arg)
	elseif verb == "out" then
		vs.out[arg] = if vs.out[arg] then nil else true
	elseif verb == "edit" then
		local open = not vs.edit
		forget(vs, h)
		vs.edit = open or nil
		local screen = screen_of(vs)
		if open and screen and screen.id == "quiet" then
			h.type("first-from", words.oclock(value_of(screen).from))
			h.type("first-to", words.oclock(value_of(screen).to))
		elseif open and screen and screen.id == "projects" then
			for _, p in value_of(screen) do
				h.type(`first-name-{p.id}`, p.name)
				h.type(`first-about-{p.id}`, p.about or "")
			end
		end
	end
end

--- Names and addresses do not stay behind when they go elsewhere.
function connections.leave(vs)
	vs.edit, vs.out, vs.way, vs.at, vs.trouble, vs.offers, vs.finished = nil, {}, nil, nil, nil, nil, nil
end

--- Another tab leads here to one offer, or to one question.
function connections.pick(vs, h, id: string)
	local what, which = string.match(id, "^(%a+):(.*)$")
	forget(vs, h)
	vs.at = if what == "screen" then which else nil
	vs.offers = what == "offer"
end

--- Opens it by itself for somebody new, until all is asked or they leave it.
function connections.greet(vs, h)
	h.as_owner("/first/view", {}, function(data)
		if type(data) == "table" and data.step ~= "done" and h.on("today") then
			vs.data = data
			h.go("first")
			h.render()
		end
	end)
end

return connections
