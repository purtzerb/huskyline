-- "Memory": the people, topics and goals the owner's memory has a page about. A page tells how things stand, what is open, and the
-- story, newest first. A private fact shows only after their tap on it, and is gone when they leave the page.

local ui = tern.ui
local rows = require("./rows")
local naming = require("./name")
local words = require("./words")

--- How long the words of a private fact stay on screen.
local SHOWN_MS = 120_000
local TIMEOUT_MS = 30_000

--- The server takes no more places for one page.
local MOST_PLACES = 2
--- So much of the story stands in sight.
local NEWEST = 6

local memory = { id = "memory", behind = "system", label = "Memory", title = "Memory", under = "Memory", every = 300_000 }

function memory.new(saved)
	return { part = saved and saved.part or "person", open = saved and saved.open, from = saved and saved.from, shown = {}, lists = {}, busy = {}, data = {} }
end

function memory.save(vs)
	return { part = vs.part, open = vs.open, from = vs.from }
end

function memory.parts()
	return { { id = "person", label = "People" }, { id = "goal", label = "Goals" }, { id = "topic", label = "Topics" } }
end

--- The page that is open over the list, if any.
function memory.inner(vs): string?
	return vs.open
end

--- Nothing private stays behind.
function memory.leave(vs)
	vs.shown = {}
end

local function read_page(vs, h)
	local id = vs.open
	if not id then
		vs.page = nil
		return
	end
	if vs.page and tostring(vs.page.id) ~= id then
		vs.page = nil
	end
	vs.trouble = nil
	h.as_owner("/owner/memory-page", { id = id, project = vs.from }, function(page, problem)
		if vs.open == id then
			vs.page, vs.trouble = page or vs.page, problem
			h.render()
		end
	end, TIMEOUT_MS)
end

function memory.load(vs, h, done)
	local part = vs.part
	local topics = part == "topic"
	h.as_owner(if topics then "/owner/memory-topics" else "/owner/memory-list", if topics then {} else { kind = part }, function(answer, problem)
		if type(answer) == "table" and topics and type(answer.projects) == "table" then
			vs.tree = answer
		elseif type(answer) == "table" and type(answer.pages) == "table" then
			vs.lists[part] = answer.pages
		end
		-- One of these is no reason to call Huskyline gone.
		vs.problem = problem
		done(nil)
	end, TIMEOUT_MS)
	read_page(vs, h)
end

--- `id` is "kind:id". Only the lists they opened are here, so a page may be there and not be known yet.
function memory.known(vs, id: string)
	local kind, page = string.match(id, "^(%a+):(.*)$")
	for _, p in vs.lists[kind] or {} do
		if tostring(p.id) == page then
			return { title = p.name, line = p.line }
		end
	end
	return { title = "A page of your memory", line = "Tap to open it" }
end

--- `id` is "kind:id", as the line on top finds a page.
function memory.pick(vs, h, id: string)
	local kind, page = string.match(id, "^(%a+):(.*)$")
	vs.part = if kind == "person" or kind == "goal" then kind else "topic"
	vs.open, vs.from, vs.moving, vs.shown = page or id, nil, nil, {}
	read_page(vs, h)
end

local function by_whom(name: string?): string?
	return if name then `by {name}` else nil
end

local function fact(vs, h, f): any
	local shown = vs.shown[f.id]
	local locked = f.private and not f.text and not shown
	local about = { words.when(f.at), f.place, by_whom(f.by or (shown and shown.by)) }
	local url = f.url or (shown and shown.url)
	return ui.node("row", { key = `f-{string.gsub(tostring(f.id), "%W", "-")}`, gap = "sm", align = "start" }, words.nodes(
		ui.node("col", { key = "text", gap = "xs", grow = 1, basis = 0 }, words.nodes(
			if locked then words.muted(`Private: {f.private}`) else words.plain(f.text or shown.text),
			words.muted(words.dots(about, 3)),
			if f.sure == false then words.muted(`Not sure{if f.doubt then `: {f.doubt}` else ""}`) else nil,
			if f["then"] then words.muted(`Since then: {f["then"]}`) else nil
		)),
		if locked then ui.button("Show", { key = "show", size = "sm", busy = vs.busy[tostring(f.id)], actions = { click = h.tap("reveal", tostring(f.id)) } }) else rows.link(url)
	))
end

local function facts(vs, h, list): { any }
	local nodes = {}
	for i, f in list do
		nodes[i] = fact(vs, h, f)
	end
	return nodes
end

local function month_of(at: number): string
	return os.date("%B %Y", at // 1000) :: string
end

--- Where a topic stands, and the choice of another place. They may give it two, as one matter can belong to two projects.
local function places(vs, h, page): any
	local names = {}
	for i, place in page.places do
		names[i] = `{place.project}, {place.group}`
	end
	if not vs.moving then
		return ui.node("row", { key = "places", gap = "sm", align = "center", wrap = true }, {
			words.muted(if #names > 0 then `Listed under {table.concat(names, " and ")}` else "Not sorted yet"),
			ui.button("Move", { key = "move", size = "sm", variant = "quiet", icon = "folder", disabled = vs.tree == nil, actions = { click = "moving" } }),
		})
	end
	local nodes = { words.plain("Where should it go? Choose one place, or two.", "strong") }
	for i, project in vs.tree.groups do
		local chips = {}
		for n, group in project.groups do
			local at = `{project.name}|{group}`
			local on = table.find(vs.moving, at) ~= nil
			chips[n] = ui.button(group, { key = `g{n}`, size = "sm", on = on, icon = if on then "check" else nil, disabled = if not on and #vs.moving >= MOST_PLACES then "Two places at most" else false, actions = { click = `place={at}` } })
		end
		table.insert(nodes, ui.node("col", { key = `p{i}`, gap = "xs" }, { words.muted(project.name), ui.node("row", { key = "groups", gap = "xs", wrap = true }, chips) }))
	end
	table.insert(nodes, ui.node("row", { key = "do", gap = "sm" }, {
		ui.button("Put it here", { key = "put", variant = "primary", busy = vs.busy.move, disabled = #vs.moving == 0 and "Choose a place first", actions = { click = h.tap("move", `{page.id}`) } }),
		ui.button("Cancel", { key = "cancel", actions = { click = "moving" } }),
	}))
	return ui.node("card", { key = "places" }, { ui.node("col", { key = "in", gap = "md" }, nodes) })
end

--- What was made one with this page, for them to take apart when that was wrong.
local function joined(vs, h, page): any
	local list = {}
	for _, one in if vs.tree then vs.tree.joined else {} do
		if one.into.id == page.id then
			table.insert(list, rows.row(`j{#list + 1}`, one.name, "", `Joined with this {words.when(one.at)}{if one.byOwner then ", by you" else ""}`, {
				ui.button("Take apart", { key = "split", size = "sm", busy = vs.busy.split, actions = { click = h.tap("split", tostring(one.id)) } }),
			}))
		end
	end
	return if #list > 0 then h.fold("memory-joined", `Also in here · {#list}`, { ui.node("col", { key = "list", gap = "md" }, list) }) else nil
end

local function goes_with(page): any
	local buttons = {}
	for i, other in page.goesWith do
		buttons[i] = ui.button(if other.open > 0 then `{other.name} · {other.open} open` else other.name, { key = `w{i}`, size = "sm", actions = { click = `open={other.id}` } })
	end
	return if #buttons > 0 then ui.node("col", { key = "with", gap = "xs" }, { words.muted("Goes with"), ui.node("row", { key = "list", gap = "xs", wrap = true }, buttons) }) else nil
end

local function page_view(vs, h): { any }
	local back = ui.node("row", { key = "back-row", role = "huskyline.stay" }, { ui.button(if vs.part == "person" then "People" elseif vs.part == "goal" then "Goals" else "Topics", { key = "back", icon = "arrow-left", variant = "quiet", actions = { click = "open=" } }) })
	local page = vs.page
	if not page then
		return { back, if vs.trouble then words.plain(vs.trouble) else ui.node("skeleton", { key = "wait", shape = "rows", rows = 5 }) }
	end
	local nodes = { back, h.heading(page.name, if #page.aka > 0 then `also {table.concat(page.aka, ", ")}` else nil) }
	if page.who and page.who ~= "" then
		table.insert(nodes, words.muted(page.who))
	end
	if page.now and page.now ~= "" then
		table.insert(nodes, words.plain(page.now))
	end
	if page.kind ~= "person" and page.kind ~= "goal" then
		table.insert(nodes, places(vs, h, page))
	end
	table.insert(nodes, goes_with(page))
	-- Opened from a project, only what belongs there stands in sight.
	local function here(f): boolean
		return not vs.from or #f.projects == 0 or table.find(f.projects, vs.from) ~= nil
	end
	local open, others = {}, {}
	for _, f in page.open do
		table.insert(if here(f) then open else others, fact(vs, h, f))
	end
	table.insert(nodes, rows.group(h, "open", "Open", open))
	-- The story by month: the newest is open, the others open on a tap.
	local months, order = {}, {}
	-- The server puts what belongs to the project first; what stands in sight goes by time.
	local story = table.move(page.facts, 1, #page.facts, 1, {})
	table.sort(story, function(a, b)
		return a.at > b.at
	end)
	for _, f in story do
		if not here(f) then
			table.insert(others, fact(vs, h, f))
			continue
		end
		local month = month_of(f.at)
		if not months[month] then
			months[month] = {}
			table.insert(order, month)
		end
		table.insert(months[month], fact(vs, h, f))
	end
	for i, month in order do
		if i == 1 then
			local all = months[month]
			table.insert(nodes, ui.node("col", { key = "newest", gap = "md" }, { ui.rule(month), table.unpack(all, 1, math.min(#all, NEWEST)) }))
			if #all > NEWEST then
				table.insert(nodes, h.fold("month-more", `{#all - NEWEST} more in {month}`, { ui.node("col", { key = "list", gap = "md" }, { table.unpack(all, NEWEST + 1) }) }))
			end
		else
			table.insert(nodes, h.fold(`month-{string.gsub(month, "%W", "-")}`, `{month} · {#months[month]}`, { ui.node("col", { key = "list", gap = "md" }, months[month]) }))
		end
	end
	if #others > 0 then
		table.insert(nodes, h.fold("memory-others", `About other projects · {#others}`, { ui.node("col", { key = "list", gap = "md" }, others) }))
	end
	table.insert(nodes, joined(vs, h, page))
	if #page.over > 0 then
		table.insert(nodes, h.fold("memory-over", `No longer so · {#page.over}`, { ui.node("col", { key = "list", gap = "md" }, facts(vs, h, page.over)) }))
	end
	return nodes
end

local function card(p, from: string?): any
	return ui.node("card", { key = `p-{string.gsub(tostring(p.id), "%W", "-")}`, min = { w = 1 }, actions = { click = if from then `from={from}|{p.id}` else `open={p.id}` } }, { ui.node("col", { gap = "xs" }, words.nodes(
		words.plain(p.name, "strong"),
		if p.line and p.line ~= "" then ui.node("text", { spans = { ui.span(p.line, "") }, lines = 2 }) else nil,
		if p.openFirst then words.muted(`Open: {p.openFirst}{if p.open > 1 then ` and {p.open - 1} more` else ""}`) else nil,
		if p.lastAt then words.muted(`last {words.when(p.lastAt)}`) else nil
	)) })
end

--- Project, group, page. A group opens on a tap; while they look for a name, what fits stands in sight.
local function tree(vs, h, fits: (any) -> boolean, finding: boolean): { any }
	local nodes = {}
	for i, project in vs.tree.projects do
		local groups = {}
		for n, group in project.groups do
			local cards, small = {}, {}
			for _, p in group.pages do
				if fits(p) then
					table.insert(cards, card(p, project.name))
				end
			end
			for _, p in group.smaller do
				if fits(p) then
					table.insert(small, ui.button(p.name, { key = `s{#small + 1}`, size = "sm", variant = "quiet", actions = { click = `from={project.name}|{p.id}` } }))
				end
			end
			if #cards + #small == 0 then
				continue
			end
			local key = `topics-{i}-{n}`
			local list = ui.node("row", { key = "small", gap = "xs", wrap = true }, small)
			if finding then
				table.insert(groups, ui.node("col", { key = key, gap = "sm" }, words.nodes(words.muted(group.name), if #cards > 0 then ui.node("col", { key = "list", gap = "sm" }, cards) else nil, if #small > 0 then list else nil)))
			else
				if #small > 0 and #cards == 0 then
					table.insert(cards, list)
				elseif #small > 0 then
					table.insert(cards, h.fold(`{key}-small`, `{#small} smaller {if #small == 1 then "one" else "ones"}`, { list }))
				end
				table.insert(groups, h.fold(key, `{group.name} · {#group.pages + #group.smaller}`, { ui.node("col", { key = "list", gap = "sm" }, cards) }))
			end
		end
		if #groups > 0 then
			table.insert(nodes, ui.node("col", { key = `t{i}`, gap = "sm" }, { h.heading(project.name), table.unpack(groups) }))
		end
	end
	return nodes
end

function memory.view(vs, h): { any }
	local nodes
	if vs.open then
		nodes = page_view(vs, h)
	else
		local topics = vs.part == "topic"
		local list = if topics then vs.tree else vs.lists[vs.part]
		nodes = { h.head("Memory"), ui.node("col", { key = "find", role = "huskyline.stay" }, { h.field("find-memory", { one = true, icon = "search", placeholder = "Find a name" }) }) }
		if not list then
			table.insert(nodes, if vs.problem then words.plain(vs.problem) else ui.node("skeleton", { key = "wait", shape = "rows", rows = 5 }))
		else
			local find = string.lower(h.typed("find-memory"))
			local function fits(p): boolean
				return find == "" or naming.finds(`{p.name} {table.concat(p.aka or {}, " ")}`, find)
			end
			local cards = if topics then tree(vs, h, fits, find ~= "") else {}
			for _, p in if topics then {} else list do
				if fits(p) then
					table.insert(cards, card(p))
				end
			end
			if #cards == 0 then
				table.insert(cards, words.muted("Nobody and nothing by that name. The line at the top searches everything."))
			end
			table.insert(nodes, ui.node("col", { key = "list", gap = if topics then "lg" else "sm" }, cards))
		end
	end
	return { ui.node("col", { key = "page", gap = "lg", max = { w = "100ch" } }, words.nodes(table.unpack(nodes, 1, table.maxn(nodes)))) }
end

local function move(vs, h, id, to: { any }, after: () -> ())
	vs.busy.move = true
	h.as_owner("/owner/memory-move", { id = id, places = tern.json.array(to) }, function(_, problem)
		vs.busy.move = nil
		if problem then
			h.toast("error", problem)
		else
			after()
		end
		h.reload("memory")
		h.render()
	end)
end

function memory.tap(vs, h, verb: string, arg: string)
	local at_page = vs.page
	if verb == "move" and at_page and tostring(at_page.id) == arg and vs.moving and #vs.moving > 0 and not vs.busy.move then
		local to, before = {}, {}
		for i, at in vs.moving do
			local project, group = string.match(at, "^(.-)|(.*)$")
			to[i] = { project = project, group = group }
		end
		for i, place in at_page.places do
			before[i] = { project = place.project, group = place.group }
		end
		move(vs, h, at_page.id, to, function()
			vs.moving = nil
			-- It is no longer opened from where it stood.
			vs.from = nil
			if #before > 0 then
				h.offer_undo(`{at_page.name} is now listed under {to[1].project}, {to[1].group}`, function()
					move(vs, h, at_page.id, before, function() end)
				end)
			end
		end)
		return
	elseif verb == "split" and not vs.busy.split then
		for _, one in if vs.tree then vs.tree.joined else {} do
			if tostring(one.id) == arg then
				h.confirm(`Take “{one.name}” and “{one.into.name}” apart?`, "Each gets its own page again, with its own facts.", "Take apart", function()
					vs.busy.split = true
					h.as_owner("/owner/memory-split", { joined = one.id }, function(_, problem)
						vs.busy.split = nil
						h.toast(if problem then "error" else "success", problem or "They are two pages again")
						h.reload("memory")
						h.render()
					end)
				end)
			end
		end
		return
	end
	if verb ~= "reveal" or vs.busy[arg] or not vs.page then
		return
	end
	local page = vs.page
	for _, list in { page.open, page.facts, page.over } do
		for _, f in list do
			if tostring(f.id) == arg then
				vs.busy[arg] = true
				local shown = vs.shown
				h.as_owner("/owner/memory-reveal", { fact = f.id }, function(told, problem)
					vs.busy[arg] = nil
					if not told then
						h.toast("error", problem)
					elseif vs.shown == shown and h.on("memory") then
						-- They may have left the page before the answer came.
						shown[f.id] = told
						tern.timer(SHOWN_MS, function()
							shown[f.id] = nil
							h.render()
						end)
					end
					h.render()
				end)
				return
			end
		end
	end
end

function memory.act(vs, h, verb: string, arg: string)
	if verb == "open" then
		-- From one page to another they stay in the project they came from.
		vs.open, vs.moving, vs.shown = if arg ~= "" then arg else nil, nil, {}
		if not vs.open then
			vs.from = nil
		end
		read_page(vs, h)
	elseif verb == "from" then
		vs.from, vs.open = string.match(arg, "^(.-)|(.*)$")
		vs.moving, vs.shown = nil, {}
		read_page(vs, h)
	elseif verb == "moving" and vs.page then
		if vs.moving then
			vs.moving = nil
			return
		end
		vs.moving = {}
		for i, place in vs.page.places do
			vs.moving[i] = `{place.project}|{place.group}`
		end
	elseif verb == "place" and vs.moving then
		local at = table.find(vs.moving, arg)
		if at then
			table.remove(vs.moving, at)
		elseif #vs.moving < MOST_PLACES then
			table.insert(vs.moving, arg)
		end
	end
end

--- Another sub-tab: its list, and no page of the one before.
function memory.part(vs, h)
	vs.open, vs.page, vs.from, vs.moving, vs.shown = nil, nil, nil, nil, {}
	h.reload("memory")
end

return memory
