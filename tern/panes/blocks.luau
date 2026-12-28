-- The page of a subject, above its talk: one sentence, one thing open and large, what matters now, and all the rest behind one line that
-- opens with a tap. The server says what stands where, and all the words (src/subject-blocks.mjs), so another arrangement needs nothing new here.

local ui = tern.ui
local sheet = require("./sheet")
local words = require("./words")

local ICONS = { now = "activity", decide = "help", numbers = "chart", calendar = "clock", pictures = "image", page = "open", text = "doc", decided = "check", files = "folder" }
local SIGNS = { picture = "image", film = "play", sound = "play", pdf = "doc", page = "globe", text = "doc", model = "box" }
--- So many pictures and decisions at first.
local FIRST = { pictures = 6, decided = 5 }
--- Numbers this old say from which day they are, in place of how long ago.
local OLD_MS = 24 * 3_600_000

local blocks = {}

local function age(ms: number): string
	return if words.now() - ms > OLD_MS then `From {words.when(ms)}` else `Read {words.ago(ms)}`
end

local function more(b, all: { any }, whole: boolean): any?
	local first = FIRST[b.kind]
	return if #all > first and not whole then ui.node("row", { key = "rest" }, { ui.button(`{#all - first} more`, { key = "more", size = "sm", variant = "quiet", icon = "arrow-down", actions = { click = `block=more|{b.id}` } }) }) else nil
end

--- A line of bars, one for each day, with the last one's number under it.
local function bars(days): any
	local series, points = {}, days.points
	for i, p in points do
		series[i] = { value = p.value, title = `{words.day(p.day)}: {p.value}` }
	end
	local last = points[#points]
	-- Tern draws a bar no wider than this, so that the last day stands under the last bar.
	return ui.node("col", { key = "days", gap = "xs", max = { w = `{math.max(24, math.floor(#points * 3.5))}ch` } }, {
		words.muted(days.label),
		ui.node("chart", { kind = "bars", series = series, min = 0, aria = `{days.label}, from {words.day(points[1].day)} to {words.day(last.day)}` }),
		ui.node("row", { key = "ends", justify = "between" }, { words.muted(words.day(points[1].day)), ui.text({ ui.span(if last.day == os.date("%Y-%m-%d") then "today " else `{words.day(last.day)}: `, "muted"), ui.span(tostring(last.value), "strong") }) }),
	})
end

--- How old the numbers are, and which source is silent.
local function told(b): { any }
	local nodes = {}
	if b.at then
		table.insert(nodes, ui.node("text", { key = "age", role = "huskyline.block.small", spans = { ui.span(`{age(b.at)}`, "muted") } }))
	end
	for _, p in b.problems do
		table.insert(nodes, words.plain(if p.since then `{p.text}. What stands here from it is from {words.when(p.since)}.` else `{p.text}.`, "warning"))
	end
	return nodes
end

--- How it does beside what it cost: a few numbers next to each other, each over its name.
local function beside(key: string, list: { any }): any
	local cells = {}
	for i, f in list do
		cells[i] = ui.node("col", { key = `c{i}`, gap = "none", grow = 1, basis = 0 }, words.nodes(
			ui.node("text", { key = "value", role = "huskyline.block.value", spans = { ui.span(f.value, "strong") } }),
			ui.node("text", { key = "label", spans = { ui.span(f.label) } }),
			if f.sub then ui.node("text", { key = "sub", role = "huskyline.block.small", spans = { ui.span(f.sub, "muted") } }) else nil
		))
	end
	return ui.node("row", { key = key, gap = "sm", align = "start" }, cells)
end

local INSIDE = {}

function INSIDE.now(_, b): { any }
	local nodes = {}
	for i, one in b.items do
		nodes[i] = ui.node("col", { key = `n{i}`, gap = "none" }, words.nodes(words.plain(one.text, "strong"), if one.line then words.muted(one.line) else nil))
	end
	table.insert(nodes, if b.at then words.muted(`As of {words.when(b.at)}`) else nil)
	return nodes
end

function INSIDE.decide(h, b): { any }
	local nodes = {}
	for i, one in b.items do
		table.insert(nodes, h.card(one.thing) or words.plain(one.title, "strong"))
	end
	for i, text in b.open do
		table.insert(nodes, ui.node("row", { key = `open{i}`, gap = "sm", align = "start" }, { ui.node("icon", { name = "help", tone = "muted" }), ui.node("col", { key = "text", grow = 1, basis = 0 }, { words.plain(text) }) }))
	end
	if #b.open > 0 then
		table.insert(nodes, words.muted("Say it in the talk below, in your own words."))
	end
	return nodes
end

function INSIDE.numbers(_, b): { any }
	local nodes = { words.plain(b.line) }
	if #b.figures > 0 then
		table.insert(nodes, beside("figures", b.figures))
	end
	if b.days then
		table.insert(nodes, bars(b.days))
	end
	if b.compare then
		table.insert(nodes, ui.node("col", { key = "compare", gap = "xs" }, { words.muted(b.compare.label), beside("rows", b.compare.rows) }))
	end
	table.move(told(b), 1, #told(b), #nodes + 1, nodes)
	return nodes
end

function INSIDE.calendar(h, b): { any }
	local coming, past = {}, {}
	for i, d in b.items do
		table.insert(if d.past then past else coming, ui.node("col", { key = `d{i}`, gap = "none" }, { ui.text({ ui.span(d.when, if d.past then "muted" else "accent strong") }), words.plain(d.text, if d.past then "muted" else nil) }))
	end
	if #past > 0 then
		table.insert(coming, h.fold(`past-{b.id}`, `Over · {#past}`, { ui.node("col", { key = "list", gap = "sm" }, past) }))
	end
	return coming
end

function INSIDE.pictures(h, b, whole: boolean): { any }
	local rows, across = {}, if h.wide then 3 else 2
	for i = 1, if whole then #b.items else math.min(#b.items, FIRST.pictures) do
		local p = b.items[i]
		local still = if p.still then sheet.picture(h.sheets(), h, p.still) else nil
		local click = { click = `block=show|{b.id}|{i}` }
		if (i - 1) % across == 0 then
			table.insert(rows, {})
		end
		table.insert(rows[#rows], ui.node("col", { key = `p{i}`, gap = "xs", grow = 1, basis = 0, actions = click }, {
			if still then ui.node("image", { key = "still", blob = still, alt = p.title, max = { h = "9lines" }, actions = click }) else ui.node("icon", { key = "sign", name = SIGNS[p.kind] or "image", tone = "muted" }),
			ui.node("text", { key = "title", spans = { ui.span(p.title), ui.span(` · {words.when(p.at)}`, "muted") }, lines = 2 }),
		}))
	end
	local nodes = {}
	for i, row in rows do
		-- The last ones are no wider than those above them.
		while #row < across do
			table.insert(row, ui.node("col", { key = `none{#row}`, grow = 1, basis = 0 }, {}))
		end
		nodes[i] = ui.node("row", { key = `row{i}`, gap = "sm", align = "start" }, row)
	end
	return words.nodes(ui.node("col", { key = "all", gap = "md" }, nodes), more(b, b.items, whole))
end

function INSIDE.page(h, b): { any }
	return {
		ui.node("web", { key = "web", role = "huskyline.block.web", url = b.url, title = b.title, h = "60vh" }),
		ui.node("row", { key = "do" }, { ui.button("Over the whole page", { key = "whole", icon = "open", actions = { click = `block=page|{b.id}` } }) }),
	}
end

function INSIDE.text(_, b): { any }
	return { if b.text ~= "" then words.markdown(b.text) else words.plain(b.line, "warning") }
end

function INSIDE.decided(_, b, whole: boolean): { any }
	local nodes = {}
	for i = 1, if whole then #b.items else math.min(#b.items, FIRST.decided) do
		local d = b.items[i]
		nodes[i] = ui.node("row", { key = `d{i}`, gap = "sm", align = "start" }, {
			ui.node("icon", { name = "check", tone = "success" }),
			ui.node("col", { key = "text", gap = "none", grow = 1, basis = 0 }, { words.plain(d.text), words.muted(`“{d.words}”, {words.when(d.at)}`) }),
		})
	end
	return words.nodes(ui.node("col", { key = "all", gap = "sm" }, nodes), more(b, b.items, whole))
end

function INSIDE.files(h, b): { any }
	local nodes = {}
	for i, one in b.items do
		-- What is gone from its own list has no card.
		table.insert(nodes, if one.thing then h.card(one.thing) else ui.node("card", { key = `file{i}`, role = "huskyline.thing", min = { w = 1 }, actions = { click = `block=file|{b.id}|{i}` } }, { ui.node("row", { key = "in", gap = "sm", align = "center" }, {
			ui.node("icon", { key = "sign", name = "file", tone = "muted" }),
			ui.node("text", { key = "title", spans = { ui.span(one.label, "strong") }, lines = 2, grow = 1, basis = 0 }),
		}) }))
	end
	return nodes
end

--- What a subject is about, open and large. The sentence on top says what it means, so nothing here says it again.
local LARGE = {}

function LARGE.numbers(_, b): { any }
	local first = if b.days then b.figures[1] else nil
	local figures = table.move(b.figures, if first then 2 else 1, #b.figures, 1, {})
	local nodes = {}
	if b.days then
		table.insert(nodes, ui.node("row", { key = "top", gap = "md", align = "end" }, words.nodes(
			ui.node("col", { key = "bars", grow = 1, basis = 0 }, { bars(b.days) }),
			if first then ui.node("col", { key = "first", gap = "none" }, words.nodes(
				ui.node("text", { key = "value", role = "huskyline.block.value", spans = { ui.span(first.value, "strong") } }),
				ui.node("text", { key = "label", spans = { ui.span(first.label) } }),
				if first.sub then ui.node("text", { key = "sub", role = "huskyline.block.small", spans = { ui.span(first.sub, "muted") } }) else nil
			)) else nil
		)))
	end
	if #figures > 0 then
		table.insert(nodes, beside("figures", figures))
	end
	if b.compare then
		table.insert(nodes, ui.node("col", { key = "compare", gap = "xs" }, { words.muted(b.compare.label), beside("rows", b.compare.rows) }))
	end
	table.move(told(b), 1, #told(b), #nodes + 1, nodes)
	return nodes
end

function LARGE.page(h, b): { any }
	local click = { click = `block=page|{b.id}` }
	local still = if b.still then sheet.picture(h.sheets(), h, b.still) else nil
	return words.nodes(
		if still then ui.node("image", { key = "hero", role = "huskyline.block.hero", blob = still, alt = b.title, actions = click }) else nil,
		ui.node("row", { key = "do" }, { ui.button(b.does, { key = "whole", variant = "primary", icon = "play", actions = click }) })
	)
end

--- One line, and what is in it once they have tapped it.
local function row(h, b, open): any
	local is_open = open[b.id] ~= nil
	local wants, bad = (b.waits or 0) > 0, b.problem or (b.problems and #b.problems > 0)
	return ui.node("col", { key = `b-{b.id}`, role = "huskyline.block" }, words.nodes(
		ui.node("row", { key = "head", role = "huskyline.block.head", gap = "sm", align = "center", aria = `{b.title}: {b.line}`, actions = { click = `block=toggle|{b.id}` } }, {
			ui.node("icon", { key = "sign", name = ICONS[b.kind] or "layers", tone = if wants then "accent" elseif bad then "warning" else "muted" }),
			ui.node("text", { key = "line", role = "huskyline.block.line", spans = { ui.span(b.title, "strong"), ui.span(if is_open then "" else `   {b.line}`, if wants then "accent" else "muted") }, lines = 1, grow = 1, basis = 0 }),
			ui.node("icon", { key = "way", name = if is_open then "chev" else "chev-r", tone = "muted" }),
		}),
		if is_open then ui.node("col", { key = "in", role = "huskyline.block.in", gap = "sm" }, if b.problem and b.kind ~= "text" then { words.plain(b.line, "warning") } else INSIDE[b.kind](h, b, open[b.id] == "all")) else nil
	))
end

--- The page of a subject: its sentence, its main block, what matters now, and the rest behind one line. `open[id]` are those they have
--- opened, "all" where they wanted to see the rest of a long one too.
function blocks.draw(h, page: any): any
	local open, main, near, rest, names = page.open, nil, {}, {}, {}
	for _, b in page.blocks do
		if b.place == "main" then
			main = b
		elseif b.place == "near" then
			table.insert(near, row(h, b, open))
		else
			table.insert(rest, row(h, b, open))
			table.insert(names, b.title)
		end
	end
	if #rest > 0 then
		local is_open = open[blocks.REST] ~= nil
		table.insert(near, ui.node("col", { key = "rest", role = "huskyline.block" }, words.nodes(
			ui.node("row", { key = "head", role = "huskyline.block.head", gap = "sm", align = "center", aria = `Everything else: {table.concat(names, ", ")}`, actions = { click = `block=toggle|{blocks.REST}` } }, {
				ui.node("icon", { key = "sign", name = "more", tone = "muted" }),
				ui.node("text", { key = "line", role = "huskyline.block.line", spans = { ui.span("Everything else"), ui.span(if is_open then "" else `   {table.concat(names, ", ")}`, "muted") }, lines = 1, grow = 1, basis = 0 }),
				ui.node("icon", { key = "way", name = if is_open then "chev" else "chev-r", tone = "muted" }),
			}),
			if is_open then ui.node("col", { key = "in", role = "huskyline.blocks" }, rest) else nil
		)))
	end
	return ui.node("col", { key = "blocks", role = "huskyline.subject", gap = "md" }, words.nodes(
		if page.sentence then ui.node("text", { key = "sentence", role = "huskyline.block.sentence", spans = { ui.span(page.sentence, "strong") } }) else nil,
		if main then ui.node("col", { key = "main", gap = "md", max = { w = "100ch" } }, if main.problem and main.kind ~= "text" then { words.plain(main.line, "warning") } else (LARGE[main.kind] or INSIDE[main.kind])(h, main, open[main.id] == "all")) else nil,
		if #near > 0 then ui.node("col", { key = "near", role = "huskyline.blocks" }, near) else nil
	))
end

--- The name of the line that holds all others.
blocks.REST = "rest"

return blocks
