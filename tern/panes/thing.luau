-- The small card of a thing, the same wherever it is named: what it is called, one line how it stands, a dot when something is new.
-- A tap opens it. A thing is "kind:id", such as "request:r-000002"; its page says what is known about it (`known` in `guide.md`).

local ui = tern.ui
local words = require("./words")

--- The page of each kind, and its sign. What they can talk about opens in the sheet, with `talk` as the way on to its page.
local KINDS = {
	idea = { view = "ideas", icon = "sparkle", talk = "Open its page" },
	request = { view = "requests", icon = "send", talk = "Open its page" },
	need = { view = "needs", icon = "help", talk = "Answer it" },
	todo = { view = "todos", icon = "list-checks", talk = "Open its page" },
	work = { view = "jobs", icon = "bot" },
	release = { view = "releases", icon = "package", talk = "Open its page" },
	memory = { view = "memory", icon = "brain" },
	show = { icon = "image" },
	-- All of it is in the sheet.
	subject = { view = "subjects", icon = "layers", talk = "" },
}

local thing = {}

export type Known = { title: string, line: string?, new: boolean?, tone: string? }

--- Its page and its id there. Nil for what is no thing.
function thing.of(id: string): (any?, string?)
	local kind, rest = string.match(id, "^(%a+):(.+)$")
	return kind and KINDS[kind], rest
end

function thing.card(id: string, known: Known, click: string, still: string?): any
	local kind = thing.of(id) :: any
	return ui.node("card", { key = `thing-{string.gsub(id, "[^%w%-]", "-")}`, role = "huskyline.thing", min = { w = 1 }, actions = { click = click } }, {
		ui.node("row", { key = "in", gap = "sm", align = "center" }, words.nodes(
			if still then ui.node("image", { key = "still", blob = still, alt = known.title, max = { w = 0.2, h = "3lines" }, actions = { click = click } }) else ui.node("icon", { key = "sign", name = kind.icon, tone = "muted" }),
			ui.node("col", { key = "text", gap = "none", grow = 1, basis = 0 }, words.nodes(
				ui.node("text", { key = "title", spans = { ui.span(known.title, "strong") }, lines = 2 }),
				if known.line and known.line ~= "" then ui.node("text", { key = "line", spans = { ui.span(known.line, known.tone or "muted") }, lines = 1 }) else nil
			)),
			if known.new then ui.node("text", { key = "new", spans = { ui.span("●", "accent") }, title = "New", aria = "New" }) else nil
		)),
	})
end

--- While its page is still being read.
function thing.waits(id: string): any
	return ui.node("card", { key = `thing-{string.gsub(id, "[^%w%-]", "-")}`, role = "huskyline.thing", min = { w = 1 } }, { ui.node("shimmer", { key = "in", text = "Looking it up…" }) })
end

return thing
