-- "Todos": your lists as they stand in their files, and the next batch of work picked from them.

local ui = tern.ui
local words = require("./words")
local work = require("./work")

local todos = { id = "todos", label = "Todos", title = "Todos", page = "/#todos" }

function todos.new(saved)
	saved = saved or {}
	return { area = saved.area or "", batch = saved.batch, tasks = {}, by_key = {} }
end

function todos.save(vs)
	return { area = vs.area, batch = vs.batch }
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
	work.read(true, function(value)
		vs.work = value or vs.work
		vs.tasks, vs.holding = vs.latest, false
		h.render()
	end)
end

function todos.load(vs, h, done, asked: boolean)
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
		h.ask("tasks", {}, function(tasks)
			if tasks then
				follow(vs, h, tasks)
			end
			done(nil)
		end)
		work.read(asked, function(value)
			vs.work = value or vs.work
			h.render()
		end)
	end)
end

local function label(item): string
	return if item.number then `{item.number}. {item.text}` else item.text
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

local function picked(vs, item): number?
	for i, one in if vs.batch then vs.batch.items else {} do
		if one.key == item.key then
			return i
		end
	end
	return nil
end

local function row(vs, h, list, item)
	local progress = progress_of(vs, list.area, item)
	local lines = { words.plain(label(item), if item.done then "muted" else "") }
	if item.fromMessage then
		table.insert(lines, words.plain("From a message: starts only after your yes", "warning"))
	end
	if #item.notes > 0 then
		table.insert(lines, words.muted(table.concat(item.notes, " ")))
	end
	local task = progress.task
	if task and task.unopened then
		table.insert(lines, words.plain("Its chat did not open. Pick it again with the rest of its batch to open it.", "warning"))
	end
	if task and task.question and not item.done then
		table.insert(lines, words.plain(`It asks: {task.question}`, "warning"))
	end
	if progress.starting and progress.starting.error then
		table.insert(lines, words.plain(`Could not start: {progress.starting.error}`, "error"))
	end
	local pick
	if item.done then
		pick = nil
	elseif progress.starting and progress.starting.step then
		pick = words.muted(`{progress.starting.step}…`)
	elseif task and not task.unopened then
		local text, tone = stage(progress)
		pick = ui.badge(text, tone)
	else
		local on = picked(vs, item) ~= nil
		pick = ui.button(if on then "Picked" else "Pick", { size = "sm", on = on, actions = { click = `pick={item.key}` } })
	end
	return ui.node("row", { key = item.key, gap = "sm", align = "start" }, words.nodes(
		ui.node("col", { key = "text", gap = "xs", grow = 1, basis = 0 }, lines),
		pick,
		ui.button(if item.done then "Open again" else "Done", { key = "done", size = "sm", variant = "quiet", icon = if item.done then "undo" else "check", busy = vs.busy == item.key, actions = { click = h.tap("done", item.key) } })
	))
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
			if item.fromMessage then words.plain("Somebody else asked for this in a message. Pressing Go is your yes to it.", "warning") else nil,
			h.field(`note-{item.key}`, { placeholder = "Anything it should know? (optional)", lines = 5 })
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
		ui.button(if #batch.items == 1 then "Go: start it" else `Go: start {#batch.items} together`, { variant = "primary", busy = vs.starting, actions = { click = h.tap("go") } }),
		ui.button("Demo video", { on = batch.demo == true, icon = "reel", actions = { click = "demo" } }),
		ui.button("Clear", { variant = "quiet", actions = { click = "clear" } }),
	}))
	return ui.node("card", { key = "batch", icon = "layers", head = `Next batch for {batch.area}`, meta = "one chat does all, one commit each" }, { ui.node("col", { key = "in", gap = "md" }, nodes) })
end

function todos.view(vs, h): { any }
	local nodes = {}
	local open = 0
	for _, list in vs.data do
		for _, item in list.items do
			open += if item.done then 0 else 1
		end
	end
	table.insert(nodes, h.head("Todos", `{open} open`, { h.refresh() }))
	local areas = { ui.button("All", { key = "all", size = "sm", on = vs.area == "", actions = { click = "area=" } }) }
	for _, list in vs.data do
		table.insert(areas, ui.button(list.area, { key = list.key, size = "sm", on = vs.area == list.area, actions = { click = `area={list.area}` } }))
	end
	table.insert(nodes, ui.node("col", { key = "filter", gap = "sm" }, words.nodes(
		if #vs.data > 1 then ui.node("row", { key = "areas", gap = "xs", wrap = true }, areas) else nil,
		h.field("find", { one = true, icon = "search", placeholder = "Find a todo" })
	)))
	if vs.batch and vs.setup then
		table.insert(nodes, batch_card(vs, h))
	end
	local find = string.lower(h.typed("find"))
	for _, list in vs.data do
		if vs.area ~= "" and vs.area ~= list.area then
			continue
		end
		local sections, order, finished, left = {}, {}, {}, 0
		for _, item in list.items do
			local text = string.lower(`{label(item)} {table.concat(item.notes, " ")}`)
			if find ~= "" and not string.find(text, find, 1, true) then
				continue
			end
			if item.done then
				table.insert(finished, row(vs, h, list, item))
				continue
			end
			left += 1
			if not sections[item.section] then
				sections[item.section] = {}
				table.insert(order, item.section)
			end
			table.insert(sections[item.section], row(vs, h, list, item))
		end
		if find ~= "" and left + #finished == 0 then
			continue
		end
		local body = {}
		if list.problem then
			table.insert(body, words.plain(list.problem, "error"))
		end
		table.insert(body, ui.node("row", { key = "add", gap = "sm", align = "center" }, {
			h.field(`add-{list.key}`, { one = true, placeholder = `Add to {list.area}`, grow = 1 }),
			ui.button("Add", { icon = "plus", disabled = h.typed(`add-{list.key}`) == "", actions = { click = h.tap("add", list.key) } }),
		}))
		for i, name in order do
			-- The section new todos go to is the one being worked from.
			if string.sub(name, 1, #(list.addTo or "")) == list.addTo or find ~= "" then
				table.insert(body, ui.node("col", { key = `s{i}`, gap = "md" }, { ui.rule(`{if name == "" then "No section" else name} · {#sections[name]}`), table.unpack(sections[name]) }))
			else
				table.insert(body, h.fold(`{list.key}-{short(name)}`, `{if name == "" then "No section" else name} · {#sections[name]}`, sections[name]))
			end
		end
		if #finished > 0 then
			table.insert(body, h.fold(`{list.key}-done`, `Done · {#finished}`, finished))
		end
		table.insert(nodes, ui.node("col", { key = `list-{list.key}`, gap = "md", max = { w = "110ch" } }, {
			ui.node("row", { key = "name", justify = "between", align = "center" }, {
				ui.text({ ui.span(list.area, "strong"), ui.span(`  {left} open{if list.changedAt then ` · changed {words.ago(list.changedAt)}` else ""}`, "muted") }),
				ui.button("Open file", { size = "sm", variant = "quiet", actions = { click = h.tap("file", list.key) } }),
			}),
			table.unpack(body),
		}))
	end
	return nodes
end

function todos.dock(vs, h): { any }
	if not vs.batch then
		return {}
	end
	-- What is picked shows down here, so that the list does not move under the finger meanwhile.
	return { ui.node("row", { key = "picked", gap = "sm", justify = "between", align = "center" }, {
		words.plain(`{#vs.batch.items} picked for {vs.batch.area}`, "strong"),
		ui.button(if vs.setup then "Close" else "Set up", { icon = if vs.setup then "x" else "arrow-right", actions = { click = "batch" } }),
	}) }
end

--- Nothing is picked any more, and no note waits for the next time the same todo is.
local function forget(vs, h)
	for _, item in vs.batch.items do
		h.clear(`note-{item.key}`)
	end
	vs.batch, vs.setup = nil, false
end

local function add(vs, h, key: string)
	local name = `add-{key}`
	local text = h.typed(name)
	for _, list in vs.data do
		if list.key == key and text ~= "" and not vs.adding then
			vs.adding = true
			h.ask("todoAdd", { area = list.area, text = text }, function(added, problem)
				vs.adding = false
				if added then
					-- Only what was sent goes; more may have been typed.
					if h.typed(name) == text then
						h.clear(name)
					end
					h.toast("success", if added.number then `Added as number {added.number}` else "Added")
				else
					h.toast("error", problem)
				end
				h.reload("todos")
				h.render()
			end)
		end
	end
end

--- Enter in a field that adds a todo. The only thing a key may do here: it decides nothing and starts nothing.
function todos.enter(vs, h, name: string): boolean
	local key = string.match(name, "^add%-(%x+)$")
	if key then
		add(vs, h, key)
	end
	return key ~= nil or name == "find"
end

local function set_done(vs, h, list, item, done: boolean, after)
	vs.busy = item.key
	h.ask("todoDone", { area = list.area, line = item.line, raw = item.raw, done = done }, function(_, problem)
		vs.busy = nil
		if problem then
			h.toast("error", problem)
		else
			after()
		end
		h.reload("todos")
		h.render()
	end)
end

function todos.tap(vs, h, verb: string, arg: string)
	if verb == "add" then
		add(vs, h, arg)
	elseif verb == "done" then
		local found = vs.by_key[arg]
		if not found or vs.busy then
			return
		end
		local list, item = found.list, found.item
		set_done(vs, h, list, item, not item.done, function()
			-- As the server writes the line.
			local now = string.gsub(item.raw, "%[[ xX]?%]", if item.done then "[]" else "[x]", 1)
			h.offer_undo(if item.done then "Open again" else "Done", function()
				set_done(vs, h, list, { key = item.key, line = item.line, raw = now }, item.done, function() end)
			end)
		end)
	elseif verb == "file" then
		for _, list in vs.data do
			if list.key == arg then
				h.ask("todoOpen", { area = list.area }, function(_, problem)
					h.toast(if problem then "error" else "success", problem or "Opened on the Mac")
				end)
			end
		end
	elseif verb == "go" and vs.batch and not vs.starting then
		local batch = vs.batch
		local items, repos = {}, tern.json.array({})
		for _, item in batch.items do
			table.insert(items, { raw = item.raw, context = h.typed(`note-{item.key}`), ownerSaidYes = if item.fromMessage then true else nil })
		end
		for _, repo in batch.repos do
			if repo.on then
				table.insert(repos, repo.name)
			end
		end
		vs.starting = true
		h.stop_typing()
		h.ask("taskStart", { area = batch.area, items = items, repos = repos, demo = batch.demo == true }, function(_, problem)
			vs.starting = false
			if problem then
				h.toast("error", problem)
			else
				forget(vs, h)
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
	end
end

function todos.act(vs, h, verb: string, arg: string)
	if verb == "area" then
		vs.area = arg
	elseif verb == "batch" then
		vs.setup = not vs.setup
		if vs.setup then
			h.reveal("main.todos.batch")
		end
	elseif verb == "clear" and vs.batch and not vs.starting then
		forget(vs, h)
	elseif vs.starting then
		return
	elseif verb == "pick" then
		local at = picked(vs, { key = arg })
		if at then
			table.remove(vs.batch.items, at)
			h.clear(`note-{arg}`)
			if #vs.batch.items == 0 then
				vs.batch, vs.setup = nil, false
			end
			return
		end
		local found = vs.by_key[arg]
		if not found then
			return
		end
		local list, item = found.list, found.item
		if vs.batch and vs.batch.area ~= list.area then
			h.toast("warn", `This batch is for {vs.batch.area}. Start or clear it first.`)
			return
		end
		if not vs.batch then
			local repos = tern.json.array({})
			for _, repo in list.repos do
				table.insert(repos, { name = repo.name, on = repo.usual })
			end
			vs.batch = { area = list.area, items = {}, repos = repos, demo = false }
		end
		table.insert(vs.batch.items, { key = item.key, raw = item.raw, number = item.number, text = item.text, fromMessage = item.fromMessage })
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
