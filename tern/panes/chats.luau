-- "Chats": the owner's chats with every agent, to go back to one or put it away.

local ui = tern.ui
local rows = require("./rows")
local words = require("./words")

local DAY = 86_400_000

local chats = { id = "chats", label = "Chats", title = "Chats", slow = true }

function chats.new()
	return { area = "", busy = {}, data = {} }
end

function chats.load(vs, h, done)
	h.ask("work", {}, function(value, problem)
		local now = {}
		for i, one in value and value.chats or {} do
			now[i] = one.id
		end
		local shape = table.concat(now, " ")
		if value and vs.shape and vs.shape ~= shape then
			h.moved("chats")
		end
		vs.shape = if value then shape else vs.shape
		vs.work, vs.problem = value or vs.work, problem
		done(nil)
	end)
end

--- In place of the list while there is none to show.
local function none(vs): { any }
	return if vs.problem then { words.plain(`Could not read them. {vs.problem}`, "warning") } else { ui.node("shimmer", { key = "reading", text = "Reading them takes a moment…" }) }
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

function chats.view(vs, h): { any }
	if not vs.work then
		return none(vs)
	end
	local controls, wanted = rows.filter(vs, h, vs.work.chats)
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
	local nodes = { h.head("Chats", nil, { h.refresh() }), controls }
	for i, list in groups do
		local title = table.remove(list, 1)
		table.insert(nodes, rows.group(h, `chats{i}`, title, list))
	end
	return nodes
end

function chats.tap(vs, h, verb: string, arg: string)
	if verb == "chat" then
		rows.run(vs, h, arg, "chatOpen", { id = arg }, function(result)
			h.toast("success", result.opened)
		end)
	elseif verb == "archive" then
		rows.run(vs, h, arg, "chatArchive", { id = arg }, function()
			local chat = rows.drop(vs.work.chats, "id", arg)
			h.offer_undo(`Archived “{if chat then chat.title else "it"}”`, function()
				rows.run(vs, h, arg, "chatRestore", { id = arg }, function()
					if chat then
						table.insert(vs.work.chats, chat)
					end
				end)
			end)
		end)
	end
end

function chats.act(vs, _h, verb: string, arg: string)
	if verb == "area" then
		vs.area = arg
	end
end

return chats
