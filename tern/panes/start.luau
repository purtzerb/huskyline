-- "Start": what is going on. Today with messages and meetings, your chats, code copies, and a new project.

local ui = tern.ui
local words = require("./words")
local work = require("./work")

local DAY = 86_400_000
local FIRST = 6
--- Reading all this asks many places, so the clock alone does it only now and then.
local FRESH_MS = 900_000
--- What failed is asked again after this long.
local FAILED_MS = 180_000
--- What this page is put together from, as it is called when it could not be read.
local SOURCES = { brief = "what is going on", inbox = "messages and meetings", work = "chats and code copies" }
local TONES = { warn = "warning", bad = "error", good = "success" }
local PARTS = { { id = "today", label = "Today" }, { id = "chats", label = "Chats" }, { id = "copies", label = "Code copies" }, { id = "project", label = "New project" } }

-- The block kind was called "status" before, and open panes keep their kind.
local start = { id = "status", label = "Start", title = "Huskyline", page = "/#brief", slow = true }

function start.new(saved)
	return { part = saved and saved.part or "today", area = "", busy = {}, read = {}, data = {} }
end

function start.save(vs)
	return { part = vs.part }
end

function start.load(vs, h, done, asked: boolean)
	local left = 3
	local function one(source: string, value: any)
		vs[source] = value or vs[source]
		left -= 1
		if left > 0 then
			h.render()
			return
		end
		-- One part that fails is named on the page. Only when all do is Huskyline itself gone.
		done(vs.read.brief.problem and vs.read.inbox.problem and vs.read.work.problem)
	end
	local function read(source: string, ask)
		local last = vs.read[source]
		if last and not asked and not last.gone and tern.now() - last.at < (if last.problem then FAILED_MS else FRESH_MS) then
			one(source, nil)
			return
		end
		ask(function(value, problem, _, gone)
			vs.read[source] = { at = tern.now(), problem = problem, gone = gone }
			one(source, value)
		end)
	end
	read("brief", function(take)
		h.ask("brief", {}, take, 120_000)
	end)
	read("inbox", function(take)
		h.ask("inbox", { all = true }, function(all, problem, refused, gone)
			if not all then
				take(nil, problem, refused, gone)
				return
			end
			h.ask("inbox", {}, function(short)
				all.onNeedsList = short and short.onNeedsList or 0
				take(all, nil)
			end)
		end)
	end)
	work.read(asked, function(value, problem)
		vs.read.work = { at = tern.now(), problem = problem }
		local ids = {}
		for i, chat in value and value.chats or {} do
			ids[i] = chat.id
		end
		local shape = table.concat(ids, " ")
		if value and vs.shape and vs.shape ~= shape then
			h.moved("status")
		end
		vs.shape = if value then shape else vs.shape
		one("work", value)
	end)
end

--- A line that says something, more about it, and at most a button or two.
local function row(key: string, text: string, tone: string?, meta: string?, buttons: { any }?, extra: string?)
	return ui.node("row", { key = key, gap = "sm", align = "start" }, {
		ui.node("col", { key = "text", gap = "xs", grow = 1, basis = 0 }, words.nodes(
			words.plain(text, tone),
			if meta and meta ~= "" then words.muted(meta) else nil,
			if extra then words.plain(extra, "warning") else nil
		)),
		table.unpack(buttons or {}),
	})
end

local function link(url: string?, text: string?)
	return if url and string.match(url, "^https://") then ui.button(text or "Open", { key = "link", size = "sm", icon = "open", actions = { click = `open={url}` } }) else nil
end

--- A heading with its rows, the first few in sight.
local function group(h, key: string, title: string, rows: { any }, empty: string?)
	if #rows == 0 and not empty then
		return nil
	end
	local nodes = { ui.rule(if #rows > 0 then `{title} · {#rows}` else title) }
	if #rows == 0 then
		table.insert(nodes, words.muted(empty :: string))
	end
	for i = 1, math.min(#rows, FIRST) do
		table.insert(nodes, rows[i])
	end
	if #rows > FIRST then
		table.insert(nodes, h.fold(`more-{key}`, `{#rows - FIRST} more`, table.move(rows, FIRST + 1, #rows, 1, {})))
	end
	return ui.node("col", { key = key, gap = "md" }, nodes)
end

local function message(vs, h, key: string, item)
	local what = if item.quiet then `Poke {item.who or "them"}{if item.integration then ` ({item.integration})` else ""}: {item.what or ""}` else item.what or ""
	local ask = string.match(item.id or "", "^ask%-") or string.match(item.id or "", "^waiting%-") or string.match(item.id or "", "^poke%-")
	return row(
		key, what, if item.priority == "high" or item.quiet then "warning" else "",
		words.dots({ item.when, if item.quiet then `quiet for {item.quiet}` else item.who, item.due, item.onList or item.project, item.from, item.why }, 6),
		words.nodes(link(item.link, "Join") or link(item.url), if item.onNeeds then ui.badge("On Needs", "muted") elseif ask then ui.button("Ask me", { key = "ask", size = "sm", busy = vs.busy[item.id], actions = { click = h.tap("ask", item.id) } }) else nil),
		item.unsure
	)
end

local function messages(vs, h): { any }
	local all = vs.inbox
	if not all then
		return {}
	end
	local read = if type(all.lastSync) == "table" then `read {all.lastSync.at}{if all.lastSync.old then ", which is a while ago" else ""}` else "not run yet"
	local rows = {}
	for i, item in all.today do
		rows[i] = message(vs, h, `today{i}`, item)
	end
	local nodes = { ui.rule(`Messages and meetings · {read}`) }
	local unread = {}
	for i, s in all.notChecked do
		unread[i] = s.source
	end
	if #unread > 0 then
		table.insert(nodes, words.plain(`Not checked: {table.concat(unread, ", ")}`, "warning"))
	end
	for _, s in all.catchingUp do
		table.insert(nodes, words.muted(`{s.source}: {s.conversationsLeft} older conversations come with the next syncs`))
	end
	for _, s in all.notOpened do
		table.insert(nodes, words.muted(`Not read, because {s.source} does not open it: {table.concat(s.chats, ", ")}`))
	end
	for _, s in all.leftOut do
		table.insert(nodes, words.muted(`Left out today because they looked private: {s.messagesToday} in {s.source}`))
	end
	if all.onNeedsList > 0 then
		table.insert(nodes, row("onNeeds", `{all.onNeedsList} from your messages {if all.onNeedsList == 1 then "waits" else "wait"} for your answer`, "", nil, { ui.button("Show", { size = "sm", actions = { click = "needs" } }) }))
	end
	if all.borrowed and #all.borrowed > 0 then
		table.insert(nodes, words.muted(`Read through the Claude account that is signed in, for now: {table.concat(all.borrowed, ", ")}`))
	end
	if #rows == 0 then
		table.insert(nodes, words.muted("No meetings today in what was read."))
	end
	table.move(rows, 1, #rows, #nodes + 1, nodes)
	for _, part in {
		{ "onYourLists", "On your lists, from messages" }, { "unsure", "Not sure it is yours" }, { "older", "Older than a few days, still open?" }, { "pokes", "People to poke" },
		{ "looksFinished", "Looks finished" }, { "meetings", "Coming meetings" }, { "forProgram", "With text for a program" },
	} do
		local items = all[part[1]] or {}
		local found = {}
		for i, item in items do
			found[i] = message(vs, h, `{part[1]}{i}`, item)
		end
		if #found > 0 then
			table.insert(nodes, h.fold(`inbox-{part[1]}`, `{part[2]} · {#found}`, found))
		end
	end
	local partners = {}
	for i, p in all.integrations or {} do
		partners[i] = row(`p{i}`, `{p.name}: {p.state}`, "", words.dots({ p.next and `Next: {p.next}{if p.about then `, {p.about}` else ""}`, `Last contact: {p.lastContact}`, p.asOf and `As of {p.asOf}` }, 3), { link(p.url) })
	end
	if #partners > 0 then
		table.insert(nodes, h.fold("inbox-partners", `Integrations · {#partners}`, partners))
	end
	if all.off and #all.off > 0 then
		local off = { words.muted("Not read at all. They can be switched on in config.json.") }
		for i, source in all.off do
			off[i + 1] = words.plain(source)
		end
		table.insert(nodes, h.fold("inbox-off", `Switched off · {#all.off}`, off))
	end
	return { ui.node("col", { key = "messages", gap = "md" }, nodes) }
end

local function today(vs, h): { any }
	local nodes = messages(vs, h)
	if not vs.brief then
		if not (vs.read.brief and vs.read.brief.problem) then
			table.insert(nodes, ui.node("shimmer", { key = "reading", text = "Reading what is going on…" }))
		end
		return nodes
	end
	for s, section in vs.brief.sections do
		local rows = {}
		for i, item in section.items do
			table.insert(rows, row(`i{i}`, item.text, TONES[item.tone] or "", item.meta, words.nodes(
				link(item.url),
				if item.tab == "chats" or item.tab == "copies" then ui.button("Show", { key = "show", size = "sm", actions = { click = `part={item.tab}` } }) else nil
			)))
		end
		table.insert(nodes, group(h, `section{s}`, section.title, rows, section.empty))
	end
	return nodes
end

local function chat_row(vs, h, chat)
	local copy
	for _, c in vs.work.copies do
		if table.find(c.chats, chat.id) then
			copy = c.name
		end
	end
	local state = if chat.live == "busy" then "Working" elseif chat.live then `Open in {chat.where}` elseif chat.folderGone then "Folder deleted" else nil
	local buttons = {}
	if (not chat.live or chat.block) and not chat.folderGone then
		table.insert(buttons, ui.button(if chat.block then "Go to it" else "Resume", { key = "go", size = "sm", busy = vs.busy[chat.id], actions = { click = h.tap("chat", chat.id) } }))
	end
	if not chat.live and chat.agent == "Claude" then
		table.insert(buttons, ui.button("Archive", { key = "archive", size = "sm", variant = "quiet", busy = vs.busy[chat.id], actions = { click = h.tap("archive", chat.id) } }))
	end
	return ui.node("col", { key = chat.id, gap = "xs" }, words.nodes(
		words.plain(chat.title, "strong"),
		words.muted(words.dots({ state, chat.area, chat.agent, words.ago(chat.at), copy and `copy: {copy}` }, 5)),
		if chat.last then words.muted(`You: {string.gsub(chat.last, "%s+", " ")}`) else nil,
		if #buttons > 0 then ui.node("row", { key = "do", gap = "sm" }, buttons) else nil
	))
end

--- Narrows chats and copies down: the controls, and whether a thing is to be shown.
local function filter(vs, h, list): (any, (area: string, ...string?) -> boolean)
	local areas, seen = { ui.button("All", { key = "all", size = "sm", on = vs.area == "", actions = { click = "area=" } }) }, {}
	for _, one in list do
		if not seen[one.area] then
			seen[one.area] = true
			table.insert(areas, ui.button(one.area, { key = `a{#areas}`, size = "sm", on = vs.area == one.area, actions = { click = `area={one.area}` } }))
		end
	end
	local find = string.lower(h.typed("find-work"))
	return ui.node("col", { key = "filter", gap = "sm" }, {
		ui.node("row", { key = "areas", gap = "xs", wrap = true }, areas),
		h.field("find-work", { one = true, icon = "search", placeholder = "Find" }),
	}), function(area, ...)
		if vs.area ~= "" and vs.area ~= area then
			return false
		end
		return find == "" or string.find(string.lower(table.concat(words.nodes(area, ...), " ")), find, 1, true) ~= nil
	end
end

--- In place of chats or copies while there are none to show.
local function no_work(vs): { any }
	return if vs.read.work and vs.read.work.problem then {} else { ui.node("shimmer", { key = "reading", text = "Reading your chats and code copies…" }) }
end

local function chats(vs, h): { any }
	if not vs.work then
		return no_work(vs)
	end
	local controls, wanted = filter(vs, h, vs.work.chats)
	local now = os.time() * 1000
	local groups = { { "Open, used in the last day" }, { "Open, but quiet for over a day" }, { "Closed this week" }, { "Older" } }
	for _, chat in vs.work.chats do
		if not wanted(chat.area, chat.title, chat.last, chat.folder) then
			continue
		end
		local age = now - chat.at
		local at = if chat.live then (if age < DAY then 1 else 2) elseif age < 7 * DAY then 3 else 4
		table.insert(groups[at], chat_row(vs, h, chat))
	end
	local nodes = { controls }
	for i, rows in groups do
		local title = table.remove(rows, 1)
		table.insert(nodes, group(h, `chats{i}`, title, rows))
	end
	return nodes
end

local COPIES = {
	{ "done", "Safe to remove", "Everything in these is merged, nothing is uncommitted, and nobody has used them for a week." },
	{ "unsaved", "Holds unsaved work", "Removing these would lose something. Commit it or throw it away on purpose." },
	{ "unfinished", "Not merged yet", "Saved on a branch, but not in the live code. Forgotten, or still to do?" },
	{ "active", "In use", "A chat or program is using it, it is on your keep list, or you used it recently." },
	{ "gone", "Already deleted", "Git still lists these, but the folders are gone." },
	{ "unknown", "Could not be checked", "Something went wrong while reading these." },
}

local function copy_row(vs, h, copy)
	local repo = string.match(copy.repo or "", "([^/]+)$")
	return ui.node("col", { key = string.sub(tern.sha256(copy.path), 1, 12), gap = "xs" }, words.nodes(
		words.plain(copy.name, "strong"),
		words.muted(words.dots({ copy.area, repo, copy.branch or "no branch", copy.at and words.ago(copy.at) }, 4)),
		if #copy.reasons > 0 then words.muted(table.concat(copy.reasons, " · ")) else nil,
		if copy.verdict == "done" and copy.onLive == false then words.plain(`Merged, but not on {copy.live} yet: {table.concat(copy.notOnLive, " · ")}`, "warning") else nil,
		if copy.subject then words.muted(copy.subject) else nil,
		if copy.verdict == "done" then ui.button("Remove", { size = "sm", variant = "danger", busy = vs.busy[copy.path], actions = { click = h.tap("remove", copy.path) } }) else nil
	))
end

local function copies(vs, h): { any }
	if not vs.work then
		return no_work(vs)
	end
	local controls, wanted = filter(vs, h, vs.work.copies)
	local nodes = { controls }
	-- The ones left alone longest come first.
	local all = table.move(vs.work.copies, 1, #vs.work.copies, 1, {})
	table.sort(all, function(a, b)
		return (a.at or 0) < (b.at or 0)
	end)
	for _, kind in COPIES do
		local rows = {}
		for _, copy in all do
			if copy.verdict == kind[1] and wanted(copy.area, copy.name, copy.branch, copy.subject) then
				table.insert(rows, copy_row(vs, h, copy))
			end
		end
		if #rows > 0 then
			table.insert(rows, 1, words.muted(kind[3]))
			table.insert(nodes, h.fold(`copies-{kind[1]}`, `{kind[2]} · {#rows - 1}`, rows))
		end
	end
	if #nodes == 1 then
		table.insert(nodes, words.muted("No code copy to show."))
	end
	return nodes
end

local function project(vs, h): { any }
	return { ui.node("col", { key = "project", gap = "md", max = { w = "80ch" } }, words.nodes(
		h.field("project-name", { one = true, placeholder = "Name" }),
		h.field("project-folder", { one = true, placeholder = "Folder (empty: a new one in Documents/coding)", below = "do" }),
		words.muted("A folder you already have is connected as it is. A new one starts with git and an empty todo list."),
		if vs.trouble then words.plain(vs.trouble, "error") else nil,
		ui.node("row", { key = "do" }, { ui.button("Add project", { variant = "primary", icon = "plus", busy = vs.busy.project, disabled = h.typed("project-name") == "", actions = { click = h.tap("project") } }) })
	)) }
end

function start.view(vs, h): { any }
	local nodes = {
		h.head("Huskyline", nil, { ui.button("Lead chat", { icon = "sparkle", busy = vs.busy.lead, actions = { click = h.tap("lead") } }), h.refresh() }),
		ui.node("tabs", { key = "parts", variant = "segmented", active = vs.part, items = PARTS }),
	}
	for source, name in SOURCES do
		local problem = vs.read[source] and vs.read[source].problem
		if problem then
			table.insert(nodes, ui.node("text", { key = `no-{source}`, spans = { ui.span(`Could not read {name}. {problem}`, "warning") } }))
		end
	end
	local part = if vs.part == "chats" then chats(vs, h) elseif vs.part == "copies" then copies(vs, h) elseif vs.part == "project" then project(vs, h) else today(vs, h)
	table.insert(nodes, ui.node("col", { key = `part-{vs.part}`, gap = "lg", max = { w = "120ch" } }, part))
	return nodes
end

local function run(vs, h, name: string, method: string, body, after)
	if vs.busy[name] then
		return
	end
	vs.busy[name] = true
	h.ask(method, body, function(result, problem)
		vs.busy[name] = nil
		if problem then
			h.toast("error", problem)
		else
			after(result)
		end
		h.render()
	end, 60_000)
end

local function drop(list, key: string, value: string)
	for i = #list, 1, -1 do
		if list[i][key] == value then
			return table.remove(list, i)
		end
	end
	return nil
end

function start.tap(vs, h, verb: string, arg: string)
	if verb == "lead" then
		run(vs, h, "lead", "leadOpen", {}, function(result)
			h.toast("success", result.opened)
		end)
	elseif verb == "ask" then
		run(vs, h, arg, "inboxAsk", { id = arg }, function()
			h.toast("success", "It is on your Needs list now")
			h.reload("needs")
			h.reload("status", true)
		end)
	elseif verb == "chat" then
		run(vs, h, arg, "chatOpen", { id = arg }, function(result)
			h.toast("success", result.opened)
		end)
	elseif verb == "archive" then
		run(vs, h, arg, "chatArchive", { id = arg }, function()
			local chat = drop(vs.work.chats, "id", arg)
			work.changed()
			h.offer_undo(`Archived “{if chat then chat.title else "it"}”`, function()
				run(vs, h, arg, "chatRestore", { id = arg }, function()
					if chat then
						table.insert(vs.work.chats, chat)
					end
					work.changed()
				end)
			end)
		end)
	elseif verb == "remove" then
		for _, copy in vs.work.copies do
			if copy.path == arg then
				h.confirm(`Remove {copy.name}?`, `The folder {copy.path} goes. Its work is already merged{if copy.branch then ` and the branch {copy.branch} stays` else ""}.{if copy.settings and #copy.settings > 0 then ` Its own {table.concat(copy.settings, ", ")} will be backed up first.` else ""}`, "Remove", function()
					run(vs, h, arg, "copyRemove", { path = arg }, function()
						drop(vs.work.copies, "path", arg)
						work.changed()
						h.toast("success", `Removed {copy.name}`)
					end)
				end)
			end
		end
	elseif verb == "project" and h.typed("project-name") ~= "" and not vs.busy.project then
		vs.busy.project, vs.trouble = true, nil
		h.stop_typing()
		h.ask("projectAdd", { name = h.typed("project-name"), folder = h.typed("project-folder") }, function(made, problem)
			vs.busy.project, vs.trouble = nil, problem
			if made then
				h.clear("project-name")
				h.clear("project-folder")
				vs.part = "today"
				h.toast("success", if made.created then `Created {made.name} in {made.folder}` else `Connected {made.name}: {words.count(made.repos, "repo")}`)
			end
			h.render()
		end, 60_000)
	end
end

function start.act(vs, h, verb: string, arg: string)
	if verb == "part" then
		vs.part = arg
	elseif verb == "needs" then
		h.go("needs")
	elseif verb == "area" then
		vs.area = arg
	elseif verb == "open" then
		h.open(arg)
	end
end

function start.select(vs, _h, id: string, item: string)
	if string.match(id, "%.parts$") then
		vs.part = item
	end
end

function start.enter(_vs, _h, name: string): boolean
	return name == "project-name" or name == "project-folder" or name == "find-work"
end

return start
