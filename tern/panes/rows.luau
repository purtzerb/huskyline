-- What the lists in the panes have in common: a line with its buttons, a heading with the first few, finding, and a tap that
-- asks the server for something.

local ui = tern.ui
local naming = require("./name")
local words = require("./words")

local FIRST = 6

local rows = {}

--- A line that says something, more about it, and at most a button or two.
function rows.row(key: string, text: string, tone: string?, meta: string?, buttons: { any }?, extra: string?)
	return ui.node("row", { key = key, gap = "sm", align = "start" }, {
		ui.node("col", { key = "text", gap = "xs", grow = 1, basis = 0 }, words.nodes(
			words.plain(text, tone),
			if meta and meta ~= "" then words.muted(meta) else nil,
			if extra then words.plain(extra, "warning") else nil
		)),
		table.unpack(buttons or {}),
	})
end

function rows.link(url: string?, text: string?)
	return if url and string.match(url, "^https://") then ui.button(text or "Open", { key = "link", size = "sm", icon = "open", actions = { click = `open={url}` } }) else nil
end

--- A heading with its rows, the first few in sight.
function rows.group(h, key: string, title: string, list: { any }, empty: string?)
	if #list == 0 and not empty then
		return nil
	end
	local nodes = { ui.rule(if #list > 0 then `{title} · {#list}` else title) }
	if #list == 0 then
		table.insert(nodes, words.muted(empty :: string))
	end
	for i = 1, math.min(#list, FIRST) do
		table.insert(nodes, list[i])
	end
	if #list > FIRST then
		table.insert(nodes, h.fold(`more-{key}`, `{#list - FIRST} more`, table.move(list, FIRST + 1, #list, 1, {})))
	end
	return ui.node("col", { key = key, gap = "md" }, nodes)
end

--- One calm line for what is taken care of: the owner need not see or worry about it. A tap opens it, and then it says what each
--- thing is and who is on it. `handled` is a list of `{ text, who }`.
function rows.calm(h, line: string, handled: { { text: string, who: string? } })
	if #handled == 0 then
		return ui.node("row", { key = "calm", gap = "sm", align = "center" }, { ui.node("icon", { name = "check", tone = "muted" }), words.muted(line) })
	end
	local list = {}
	for i, one in handled do
		list[i] = rows.row(`c{i}`, one.text, "", one.who)
	end
	return h.fold("calm", line, { ui.node("col", { key = "handled", gap = "md" }, list) })
end

--- "All fine", with how much is being handled.
function rows.fine(n: number): string
	return if n == 0 then "All fine" else `All fine. {words.count(n, "thing is", "things are")} being handled.`
end

--- Narrows chats and copies down: the controls, and whether a thing is to be shown.
function rows.filter(vs, h, list): (any, (area: string, ...string?) -> boolean)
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
		return find == "" or naming.finds(table.concat(words.nodes(area, ...), " "), find)
	end
end

function rows.run(vs, h, name: string, method: string, body, after)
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

function rows.drop(list, key: string, value: string)
	for i = #list, 1, -1 do
		if list[i][key] == value then
			return table.remove(list, i)
		end
	end
	return nil
end

return rows
