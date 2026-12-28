-- "Todos": your lists as they stand in their files, and the next batch of work picked from them. A tap on a todo opens it
-- in its place: its details can be written there, which are the lines below it in the file, and it can be started.

local ui = tern.ui
local naming = require("./name")
local words = require("./words")

local todos = { id = "todos", label = "Todos", title = "Todos" }

function todos.new(saved)
	saved = saved or {}
	return { part = saved.part or "", batch = saved.batch, open = saved.open, base = saved.base or {}, other = saved.other or {}, tasks = {}, by_key = {} }
end

function todos.save(vs)
	return { part = vs.part, batch = vs.batch, open = vs.open, base = vs.base, other = vs.other }
end

--- The details they wrote for a todo and that are not in the file yet. `vs.base` holds what the file said when they began.
local function unsaved(vs, h, key: string): string?
	local typed = h.typed(`details-{key}`)
	return if vs.base[key] and typed ~= vs.base[key] then typed else nil
end

local function picked(vs, key: string): number?
	for i, one in if vs.batch then vs.batch.items else {} do
		if one.key == key then
			return i
		end
	end
	return nil
end

local function take_out(vs, key: string)
	local at = picked(vs, key)
	if at then
		table.remove(vs.batch.items, at)
		if #vs.batch.items == 0 then
			vs.batch, vs.setup = nil, false
		end
	end
end

--- Brings the fields for details in line with the file: those of the open todo and of the picked ones.
local function fields(vs, h)
	local function has(key: string)
		local found = vs.by_key[key]
		if found and not vs.base[key] then
			vs.base[key] = words.trim(found.item.details)
			-- What they had typed before the pane was closed is newer.
			if h.typed(`details-{key}`) == "" then
				h.fill(`details-{key}`, vs.base[key])
			end
		end
	end
	if vs.open then
		has(vs.open)
	end
	for _, item in if vs.batch then vs.batch.items else {} do
		has(item.key)
	end
	for key, base in table.clone(vs.base) do
		local found = vs.by_key[key]
		local mine = unsaved(vs, h, key)
		local now = found and words.trim(found.item.details)
		if not mine and (not found or (key ~= vs.open and not picked(vs, key))) then
			vs.base[key], vs.other[key] = nil, nil
			h.clear(`details-{key}`)
		elseif now and now ~= base then
			vs.base[key] = now
			if not mine then
				h.fill(`details-{key}`, now)
			elseif mine ~= now then
				vs.other[key] = true
			end
		end
	end
end

local function short(text: string): string
	return string.sub(tern.sha256(text), 1, 12)
end

--- Takes in which batches are starting. One that has started stands in the slow reading of all work only, so until that
--- is there the last step stays on screen, and nothing is offered twice.
local function follow(vs, h, tasks)
	vs.latest = tasks
	if vs.holding then
		return
	end
	local begun = false
	for name, task in vs.tasks do
		-- "sent" stands for a batch until the server names it.
		if task.step and name ~= "sent" and not (tasks[name] and tasks[name].step) then
			begun = true
		end
	end
	if vs.tasks.sent then
		begun = begun or next(tasks) == nil
	end
	if not begun then
		vs.tasks = tasks
		return
	end
	vs.holding = true
	h.anew("work", function(value)
		vs.work = value or vs.work
		vs.tasks, vs.holding = vs.latest, false
		h.render()
	end)
end

--- Opens the todo a tap elsewhere asked for, as soon as the lists are read.
local function reach(vs, h)
	for key, found in if vs.wanted then vs.by_key else {} do
		if `{found.list.area}|{found.item.text}` == vs.wanted then
			vs.open, vs.wanted = key, nil
			fields(vs, h)
			return
		end
	end
end

function todos.load(vs, h, done)
	h.ask("todos", {}, function(lists, problem)
		if not lists then
			done(problem)
			return
		end
		vs.by_key = {}
		local shape = {}
		for _, list in lists do
			list.key = short(list.area)
			for _, item in list.items do
				local key = short(`{list.area}|{item.raw}`)
				-- Two lines may say the same.
				item.key = if vs.by_key[key] then short(`{list.area}|{item.raw}|{item.line}`) else key
				vs.by_key[item.key] = { list = list, item = item }
				table.insert(shape, item.key)
			end
		end
		local now = table.concat(shape, " ")
		if vs.shape and vs.shape ~= now then
			h.moved("todos")
		end
		vs.shape = now
		vs.data = lists
		-- The project they had chosen may be gone or have another name.
		local there = vs.part == ""
		for _, list in lists do
			there = there or list.key == vs.part
		end
		if not there then
			vs.part = ""
		end
		if not vs.saving then
			fields(vs, h)
		end
		reach(vs, h)
		h.ask("tasks", {}, function(tasks)
			if tasks then
				follow(vs, h, tasks)
			end
			done(nil)
		end)
		h.ask("work", {}, function(value)
			vs.work = value or vs.work
			h.render()
		end)
	end)
end

local function label(item): string
	return if item.number then `{item.number}. {item.text}` else item.text
end

--- The first sentence of a todo without what only an agent needs: files, branches, hashes. All of it is there when it opens.
local function plain(item): string
	local text = string.gsub(item.text, "%s*(%b())", function(aside)
		return if string.match(aside, "[/_]") or string.match(aside, "%x%x%x%x%x%x%x") then "" else nil
	end)
	text = string.match(text, "^(.-[%.%?!])%s+%u") or text
	return if item.number then `{item.number}. {text}` else text
end

--- Whether it is the owner's: on the list they work from, and not written for the lead.
local function is_own(list, item): boolean
	return not item.forLead and string.sub(item.section, 1, #(list.addTo or "")) == list.addTo
end

--- The heading of a part of the file as they would say it.
local function heading(name: string): string
	local words_ = words.trim((string.gsub(name, "%s*%b()", "")))
	if words_ == "" then
		return "Without a heading"
	end
	return if words_ == string.upper(words_) then string.sub(words_, 1, 1) .. string.lower(string.sub(words_, 2)) else words_
end

local function same(a, b): boolean
	return if a.number then a.number == b.number else a.text == b.text
end

--- Where a todo is being worked on: starting now, or in a batch that still has its folder.
local function progress_of(vs, area: string, item)
	local function find(tasks)
		for _, task in tasks do
			if task.area == area then
				for _, i in task.items do
					if same(i, item) then
						return task, i.done
					end
				end
			end
		end
		return nil
	end
	local starting = find(vs.tasks)
	if starting then
		return { starting = starting }
	end
	local task, finished = find(vs.work and vs.work.tasks or {})
	return if task then { task = task, finished = finished } else {}
end

local function stage(progress): (string, string)
	local at = progress.task.stage
	if string.match(at, "^waiting on ") then
		return "Waiting on you", "warning"
	elseif at and at ~= "done" then
		return string.upper(string.sub(at, 1, 1)) .. string.sub(at, 2), "accent"
	end
	return if progress.finished then "Ready to check" else "Started", "success"
end

--- Where the details of a todo are written, and what became of them.
local function details(vs, h, key: string, below: string?): any
	local mine = unsaved(vs, h, key)
	-- What is chosen stands among the words, as they are lines of the list like any other.
	local _, plus = h.beside(`details-{key}`, function(files)
		local typed = h.typed(`details-{key}`)
		for i, path in files do
			files[i] = `File: {path}`
		end
		h.type(`details-{key}`, `{typed}{if typed ~= "" then "\n" else ""}{table.concat(files, "\n")}`)
	end)
	return ui.node("col", { key = "details", gap = "xs" }, words.nodes(
		words.muted("Details"),
		h.field(`details-{key}`, { placeholder = "What it should know, links, what you want. It goes along when it starts.", aria = "Details", lines = 12, below = below }),
		h.sent(words.files(h.typed(`details-{key}`))),
		if vs.other[key] and mine then words.plain(`Your list now says something else: “{vs.base[key]}”. Save puts yours in its place.`, "warning") else nil,
		ui.node("row", { key = "do", gap = "sm", align = "center" }, words.nodes(
			plus,
			if mine then ui.button("Save", { key = "save", size = "sm", icon = "check", busy = vs.saving == key, actions = { click = h.tap("save", key) } }) else nil
		))
	))
end

--- What is known about a todo beside its words.
local function state_of(vs, h, list, item)
	local progress = progress_of(vs, list.area, item)
	local task = progress.task
	local lines, badge = {}, nil
	if item.fromMessage then
		table.insert(lines, words.plain("From a message: starts only after you say yes", "warning"))
	end
	if task and task.unopened then
		table.insert(lines, words.plain("Its chat did not open. Start it again with the rest of its batch to open it.", "warning"))
	end
	if task and task.question and not item.done then
		table.insert(lines, words.plain(`It asks: {task.question}`, "warning"))
	end
	if progress.starting and progress.starting.error then
		table.insert(lines, words.plain(`Could not start: {progress.starting.error}`, "error"))
	end
	local free = false
	if item.done then
		badge = nil
	elseif progress.starting and progress.starting.step then
		badge = words.muted(`{progress.starting.step}…`)
	elseif task and not task.unopened then
		badge = ui.badge(stage(progress))
	else
		free = true
		badge = if picked(vs, item.key) then ui.badge("Picked", "accent") else nil
	end
	return lines, badge, free
end

--- A todo as it stands in the list. A tap anywhere on it opens it.
local function row(vs, h, list, item)
	local lines, badge = state_of(vs, h, list, item)
	table.insert(lines, 1, ui.node("text", { spans = { ui.span(plain(item), if item.done then "muted" else "") }, lines = 2 }))
	if unsaved(vs, h, item.key) then
		table.insert(lines, words.plain("Your details are not saved yet", "warning"))
	end
	return ui.node("card", { key = item.key, min = { w = 1 }, actions = { click = `open={item.key}` } }, {
		ui.node("row", { key = "in", gap = "sm", align = "start" }, words.nodes(ui.node("col", { key = "text", gap = "xs", grow = 1, basis = 0 }, lines), badge)),
	})
end

--- The todo they tapped, with all of it and all they can do with it.
local function opened(vs, h, list, item)
	local lines, badge, free = state_of(vs, h, list, item)
	local key = item.key
	local busy = vs.busy == key
	local buttons = {}
	if free then
		table.insert(buttons, ui.button("Start now", { key = "start", variant = "primary", icon = "play", busy = vs.starting == key, actions = { click = h.tap("start", key) } }))
		local on = picked(vs, key) ~= nil
		table.insert(buttons, ui.button(if on then "Take out of the batch" else "Add to batch", { key = "pick", icon = if on then "x" else "layers", actions = { click = `pick={key}` } }))
	end
	table.insert(buttons, ui.button(if item.done then "Open again" else "Done", { key = "done", icon = if item.done then "undo" else "check", busy = busy, actions = { click = h.tap("done", key) } }))
	if not item.done then
		table.insert(buttons, ui.button("Not needed", { key = "drop", variant = "quiet", disabled = busy, actions = { click = h.tap("drop", key) } }))
	end
	table.insert(buttons, h.talk_button(`todo:{list.area}|{item.text}`))
	return ui.node("card", { key = `open-{key}`, selected = true }, {
		ui.node("col", { key = "in", gap = "md" }, words.nodes(
			ui.node("row", { key = "top", gap = "sm", align = "start" }, words.nodes(
				ui.node("text", { key = "name", spans = { ui.span(label(item), "strong") }, grow = 1, basis = 0, actions = { click = `open={key}` } }),
				badge,
				ui.button("", { key = "close", size = "sm", variant = "quiet", icon = "x", title = "Close", actions = { click = `open={key}` } })
			)),
			if #lines > 0 then ui.node("col", { key = "state", gap = "xs" }, lines) else nil,
			if free and item.fromMessage then words.muted("Pressing Start now counts as your yes.") else nil,
			details(vs, h, key, "do"),
			ui.node("row", { key = "do", gap = "sm", wrap = true }, buttons)
		)),
	})
end

--- What is picked for the next batch, with a note for each and the code it needs.
local function batch_card(vs, h)
	local batch = vs.batch
	local nodes = {}
	for _, item in batch.items do
		table.insert(nodes, ui.node("col", { key = item.key, gap = "xs" }, words.nodes(
			ui.node("row", { gap = "sm", align = "start" }, {
				ui.node("text", { spans = { ui.span(label(item), "strong") }, grow = 1, basis = 0 }),
				ui.button("Take out", { size = "sm", variant = "quiet", actions = { click = `pick={item.key}` } }),
			}),
			if item.fromMessage then words.plain("Somebody else asked for this in a message. Pressing Go counts as your yes.", "warning") else nil,
			details(vs, h, item.key)
		)))
	end
	local extras = {}
	if #batch.repos > 1 then
		for i, repo in batch.repos do
			table.insert(extras, ui.button(repo.name, { size = "sm", on = repo.on, icon = if repo.on then "check" else "plus", actions = { click = `repo={i}` } }))
		end
	end
	if #extras > 0 then
		table.insert(nodes, ui.node("row", { key = "repos", gap = "xs", wrap = true }, { words.muted("Code it needs:"), table.unpack(extras) }))
	end
	table.insert(nodes, ui.node("row", { key = "go", gap = "sm", wrap = true }, {
		ui.button("Demo video", { on = batch.demo == true, icon = "reel", actions = { click = "demo" } }),
		ui.button("Clear", { variant = "quiet", actions = { click = "clear" } }),
	}))
	return ui.node("card", { key = "batch", icon = "layers", head = `Next batch for {batch.area}`, meta = "one chat does them all, one commit each" }, { ui.node("col", { key = "in", gap = "md" }, nodes) })
end

--- A sub-tab for each project.
function todos.parts(vs)
	local parts = { { id = "", label = "All" } }
	for i, list in vs.data or {} do
		parts[i + 1] = { id = list.key, label = list.area }
	end
	return parts
end

function todos.view(vs, h): { any }
	local nodes = {}
	local open = 0
	for _, list in vs.data do
		for _, item in list.items do
			open += if not (item.done or item.watch) and is_own(list, item) then 1 else 0
		end
	end
	table.insert(nodes, h.head("Todos", `{open} yours`))
	table.insert(nodes, h.field("find", { one = true, icon = "search", placeholder = "Find a todo" }))
	if vs.batch and vs.setup then
		table.insert(nodes, batch_card(vs, h))
	end
	-- Somebody rewrote the line while they were typing below it. Their text must not go with it.
	for key in vs.base do
		if not vs.by_key[key] and unsaved(vs, h, key) then
			table.insert(nodes, ui.node("card", { key = `lost-{key}`, tone = "warning", head = "This todo was changed in your list while you were writing" }, {
				h.field(`details-{key}`, { aria = "Details", lines = 12 }),
				ui.button("Throw my text away", { key = "drop", size = "sm", variant = "quiet", actions = { click = h.tap("discard", key) } }),
			}))
		end
	end
	local function draw(list, item)
		return if item.key == vs.open then opened(vs, h, list, item) else row(vs, h, list, item)
	end
	local find = string.lower(h.typed("find"))
	for _, list in vs.data do
		if vs.part ~= "" and vs.part ~= list.key then
			continue
		end
		-- Their own first and in sight; what other parts of the file hold, and what the lead sees to, behind a line each.
		local yours, leads, sections, order, watched, finished = {}, {}, {}, {}, {}, {}
		local left = 0
		for _, item in list.items do
			local text = string.lower(`{label(item)} {table.concat(item.notes, " ")}`)
			if find ~= "" and not naming.finds(text, find) then
				continue
			end
			if item.done then
				table.insert(finished, draw(list, item))
				continue
			elseif item.watch then
				table.insert(watched, draw(list, item))
				continue
			end
			left += 1
			if item.forLead then
				table.insert(leads, draw(list, item))
			elseif is_own(list, item) then
				table.insert(yours, draw(list, item))
			else
				if not sections[item.section] then
					sections[item.section] = {}
					table.insert(order, item.section)
				end
				table.insert(sections[item.section], draw(list, item))
			end
		end
		if find ~= "" and left + #finished + #watched == 0 then
			continue
		end
		local body = { h.about(list.area) }
		if list.problem then
			table.insert(body, words.plain(list.problem, "error"))
		end
		table.insert(body, h.write(`add-{list.key}`, { key = "add", verb = "add", arg = list.key, along = true, placeholder = `Add to {list.area}`, title = "Add" }))
		local function part(key: string, title: string, cards)
			if #cards > 0 and find ~= "" then
				table.insert(body, ui.node("col", { key = key, gap = "sm" }, { ui.rule(`{title} · {#cards}`), table.unpack(cards) }))
			elseif #cards > 0 then
				table.insert(body, h.fold(`{list.key}-{key}`, `{title} · {#cards}`, { ui.node("col", { key = "list", gap = "sm" }, cards) }))
			end
		end
		if #yours > 0 then
			table.insert(body, ui.node("col", { key = "yours", gap = "sm" }, { ui.rule(`Yours · {#yours}`), table.unpack(yours) }))
		end
		for _, name in order do
			part(short(name), heading(name), sections[name])
		end
		part("lead", "The lead takes care of these", leads)
		part("watch", "Just to watch", watched)
		if #finished > 0 then
			table.insert(body, h.fold(`{list.key}-done`, `Done · {#finished}`, finished))
		end
		table.insert(nodes, ui.node("col", { key = `list-{list.key}`, gap = "md", max = { w = "110ch" } }, {
			ui.node("row", { key = "name", justify = "between", align = "center" }, {
				ui.text({ ui.span(list.area, "strong"), ui.span(`  {#yours} yours{if list.changedAt then ` · changed {words.ago(list.changedAt)}` else ""}`, "muted") }),
				ui.button("Open file", { size = "sm", variant = "quiet", actions = { click = h.tap("file", list.key) } }),
			}),
			table.unpack(body),
		}))
	end
	table.insert(nodes, h.links({ { "project", "New project", "plus" } }))
	return nodes
end

function todos.dock(vs, h): { any }
	if not vs.batch then
		return {}
	end
	-- What is picked shows down here, so that the list does not move under their finger while they pick.
	return { ui.node("row", { key = "picked", gap = "sm", justify = "between", align = "center" }, {
		words.plain(`{#vs.batch.items} picked for {vs.batch.area}`, "strong"),
		ui.node("row", { key = "do", gap = "sm" }, words.nodes(
			ui.button(if vs.setup then "Close" else "Set up", { key = "setup", variant = if vs.setup then "quiet" else nil, icon = if vs.setup then "x" else "arrow-right", actions = { click = "batch" } }),
			-- Down here it stays in sight over the phone's keyboard while they write the details.
			if vs.setup then ui.button(if #vs.batch.items == 1 then "Go: start it" else `Go: start {#vs.batch.items} together`, { key = "go", variant = "primary", busy = vs.starting == "batch", actions = { click = h.tap("go") } }) else nil
		)),
	}) }
end

--- Writes the details they changed into their list, one todo after the other, and then goes on. What could not be written
--- stays in its field. Where the list says something else by now, theirs goes over it only when they press Save: `asked` is
--- that todo.
local function save(vs, h, after: (() -> ())?, asked: string?, tried: { [string]: boolean }?)
	local done = tried or {}
	if vs.saving then
		-- What is on its way may be older than what they typed since.
		if after or asked then
			table.insert(vs.waiting, { after = after, asked = asked })
		end
		return
	end
	for key in vs.base do
		local mine, found = unsaved(vs, h, key), vs.by_key[key]
		if mine and found and not done[key] and (not vs.other[key] or key == asked) then
			done[key] = true
			vs.saving, vs.waiting = key, vs.waiting or {}
			h.ask("todoDetails", { area = found.list.area, line = found.item.line, raw = found.item.raw, details = { before = vs.base[key], after = mine } }, function(now, problem)
				vs.saving = nil
				if now then
					vs.base[key], vs.other[key] = words.trim(now.details), nil
					found.item.details = now.details
					-- They may have typed on.
					if h.typed(`details-{key}`) == mine and vs.base[key] ~= mine then
						h.fill(`details-{key}`, vs.base[key])
					end
				else
					h.toast("error", `Your details are not saved: {problem}`)
				end
				save(vs, h, after, asked, done)
			end)
			h.render()
			return
		end
	end
	local waiting = vs.waiting or {}
	vs.waiting = {}
	if after then
		after()
	end
	for _, one in waiting do
		save(vs, h, one.after, one.asked)
	end
	if next(done) then
		h.reload("todos")
	end
	h.render()
end

local function add(vs, h, key: string)
	for _, list in vs.data do
		if list.key == key then
			h.post(`add-{key}`, "/todos/add", function(text)
				return { area = list.area, text = text }
			end, function(added)
				h.toast("success", if added.number then `Added as number {added.number}` else "Added")
				h.reload("todos")
			end)
		end
	end
end

--- Enter in the field that looks for one does nothing: it looks while they type.
function todos.enter(_vs, _h, name: string): boolean
	return name == "find"
end

--- What is dealt with closes and leaves the batch. Another one they opened meanwhile stays open.
local function shut(vs, key: string)
	if vs.open == key then
		vs.open = nil
	end
	take_out(vs, key)
end

--- One change of a todo in their file, after what they typed below it.
local function change(vs, h, key: string, method: string, body, after: (any) -> ())
	vs.busy = key
	h.ask(method, body, function(now, problem)
		vs.busy = nil
		if now then
			after(now)
		else
			h.toast("error", problem)
		end
		h.reload("todos")
		h.render()
	end)
end

--- Ticks a todo or opens it again. A ticked one goes from the batch as well.
local function tick(vs, h, key: string)
	local found = vs.by_key[key]
	local list, item = found.list, found.item
	change(vs, h, key, "todoDone", { area = list.area, line = item.line, raw = item.raw, done = not item.done }, function()
		shut(vs, key)
		-- As the server writes the line.
		local now = string.gsub(item.raw, "%[[ xX]?%]", if item.done then "[]" else "[x]", 1)
		h.offer_undo(if item.done then "Open again" else "Done", function()
			change(vs, h, key, "todoDone", { area = list.area, line = item.line, raw = now, done = item.done }, function() end)
		end)
	end)
end

--- Ticks a todo that is not to be done, and says so below it: whoever reads the list must not take it for work done.
local function drop(vs, h, key: string)
	local found = vs.by_key[key]
	local list, item = found.list, found.item
	local old = item.details
	local note = `Not needed ({os.date("%b")} {os.date("*t").day})`
	local new = if old == "" then note else `{old}\n{note}`
	change(vs, h, key, "todoDetails", { area = list.area, line = item.line, raw = item.raw, done = true, details = { before = old, after = new } }, function(now)
		shut(vs, key)
		h.offer_undo("Not needed", function()
			change(vs, h, key, "todoDetails", { area = list.area, line = item.line, raw = now.raw, done = false, details = { before = now.details, after = old } }, function() end)
		end)
	end)
end

--- Starts todos of one list together. `which` is what shows as starting meanwhile.
local function start(vs, h, which: string, batch)
	vs.starting = which
	h.stop_typing()
	save(vs, h, function()
		local items, repos = {}, tern.json.array({})
		for _, item in batch.items do
			-- What is in their list goes along by itself. Only what could not be written there is sent.
			table.insert(items, { raw = item.raw, context = unsaved(vs, h, item.key) or "", ownerSaidYes = if item.fromMessage then true else nil })
		end
		for _, repo in batch.repos do
			if repo.on then
				table.insert(repos, repo.name)
			end
		end
		h.ask("taskStart", { area = batch.area, items = items, repos = repos, demo = batch.demo == true }, function(_, problem)
			vs.starting = nil
			if problem then
				h.toast("error", problem)
			else
				for _, item in table.clone(batch.items) do
					shut(vs, item.key)
				end
				local tasks = { sent = { area = batch.area, items = batch.items, step = "Starting" } }
				for name, task in vs.tasks do
					tasks[name] = task
				end
				vs.tasks = tasks
				h.toast("success", "Making fresh copies of the code. A chat opens in Tern when they are ready.")
			end
			h.reload("todos")
			h.render()
		end, 60_000)
	end)
end

local function new_batch(list, items)
	local repos = tern.json.array({})
	for _, repo in list.repos do
		table.insert(repos, { name = repo.name, on = repo.usual })
	end
	return { area = list.area, items = items, repos = repos, demo = false }
end

local function to_start(item)
	return { key = item.key, raw = item.raw, number = item.number, text = item.text, fromMessage = item.fromMessage }
end

--- `id` is "area|words", as the line on top finds it. The words go in the search field, which opens every section.
--- `id` is "area|text", as the line on top finds a todo.
function todos.known(vs, id: string)
	for _, one in vs.by_key do
		if `{one.list.area}|{one.item.text}` == id then
			return { title = one.item.text, line = words.dots({ one.list.area, if one.item.done then "Done" else nil }, 2) }
		end
	end
	return nil
end

function todos.pick(vs, h, id: string)
	vs.part, vs.wanted = "", id
	h.fill("find", string.match(id, "|(.*)$") or "")
	reach(vs, h)
end

function todos.tap(vs, h, verb: string, arg: string)
	if verb == "add" then
		add(vs, h, arg)
	elseif verb == "save" then
		save(vs, h, nil, arg)
	elseif verb == "discard" then
		vs.base[arg], vs.other[arg] = nil, nil
		h.clear(`details-{arg}`)
	elseif verb == "done" or verb == "drop" then
		if vs.by_key[arg] and not vs.busy and not vs.starting then
			h.stop_typing()
			save(vs, h, function()
				if unsaved(vs, h, arg) then
					h.toast("warn", "Your details are not in your list yet. Save or delete them first.")
				elseif vs.by_key[arg] and not vs.busy then
					(if verb == "done" then tick else drop)(vs, h, arg)
				end
			end)
		end
	elseif verb == "file" then
		for _, list in vs.data do
			if list.key == arg then
				h.ask("todoOpen", { area = list.area }, function(_, problem)
					h.toast(if problem then "error" else "success", problem or "Opened on the Mac")
				end)
			end
		end
	elseif verb == "start" and vs.by_key[arg] and not vs.starting and not vs.busy then
		local found = vs.by_key[arg]
		start(vs, h, arg, new_batch(found.list, { to_start(found.item) }))
	elseif verb == "go" and vs.batch and not vs.starting and not vs.busy then
		start(vs, h, "batch", vs.batch)
	end
end

function todos.act(vs, h, verb: string, arg: string)
	if verb == "batch" then
		vs.setup = not vs.setup
		if vs.setup then
			h.reveal("main.todos.batch")
		end
	elseif verb == "open" then
		vs.open = if vs.open == arg then nil else arg
		h.stop_typing()
		fields(vs, h)
		-- What they typed is in their list as soon as they leave it.
		save(vs, h)
	elseif vs.starting then
		return
	elseif verb == "clear" then
		vs.batch, vs.setup = nil, false
		save(vs, h)
	elseif verb == "pick" then
		if picked(vs, arg) then
			take_out(vs, arg)
			save(vs, h)
			return
		end
		local found = vs.by_key[arg]
		if not found then
			return
		end
		if vs.batch and vs.batch.area ~= found.list.area then
			h.toast("warn", `This batch is for {vs.batch.area}. Start or clear it first.`)
			return
		end
		vs.batch = vs.batch or new_batch(found.list, {})
		table.insert(vs.batch.items, to_start(found.item))
		fields(vs, h)
		save(vs, h)
	elseif verb == "repo" and vs.batch then
		local repo = vs.batch.repos[tonumber(arg)]
		if repo then
			repo.on = not repo.on
		end
	elseif verb == "demo" and vs.batch then
		vs.batch.demo = not vs.batch.demo
	end
end

return todos
