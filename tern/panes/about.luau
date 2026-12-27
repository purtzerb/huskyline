-- What each page is for, in `tern/about.json`: one file with all the words, so that anybody can put them in their own. The
-- sentence goes once they know the page; "?" on top always tells more.

local ui = tern.ui
local words = require("./words")

--- After so many visits they know what the page is for.
local KNOWN = 10

local about = {}
local texts = (tern.json.decode(tern.fs.read(`{tern.plugin.dir}/about.json`)) :: any).views

--- `at` is "view" or "view/part". A part without words of its own has those of its view.
function about.of(at: string): any
	return texts[at] or texts[string.match(at, "^[^/]+") or at]
end

local function kept(name: string): { [string]: any }
	local ok, value = pcall(tern.kv.get, name)
	return if ok and type(value) == "table" then value else {}
end

--- The name under which visits are counted: parts that share their words count as one.
local function name_of(at: string): string
	return if texts[at] then at else string.match(at, "^[^/]+") or at
end

--- They went to this page.
function about.visited(at: string)
	local visits = kept("visits")
	local name = name_of(at)
	if (visits[name] or 0) < KNOWN then
		visits[name] = (visits[name] or 0) + 1
		pcall(tern.kv.set, "visits", visits)
	end
end

function about.got(at: string)
	local got = kept("got")
	got[name_of(at)] = true
	pcall(tern.kv.set, "got", got)
end

--- The sentence under a page's name: larger the first time, gray after that, and gone when they know the page.
function about.sentence(at: string): any?
	local text = about.of(at)
	if not text then
		return nil
	end
	local name = name_of(at)
	-- A page may need its room for something else, and then a few times are enough.
	if text.visits and (kept("got")[name] or (kept("visits")[name] or 0) > text.visits) then
		return nil
	end
	if not kept("got")[name] then
		return ui.node("row", { key = "about", gap = "sm", align = "center", max = { w = "80ch" } }, {
			ui.node("col", { key = "line", grow = 1, basis = 0 }, { words.plain(text.line) }),
			ui.button("Got it", { key = "got", size = "sm", variant = "quiet", icon = "check", actions = { click = `got={at}` } }),
		})
	end
	return if (kept("visits")[name] or 0) < KNOWN then ui.node("text", { key = "about", spans = { ui.span(text.line, "muted") } }) else nil
end

--- The pop-up behind "?". `more` is what the page itself has to offer there.
function about.pop(at: string, title: string, h, more: any?): any
	local text = about.of(at)
	if not text then
		return h.pop("help", title, { h.refresh() })
	end
	local states = {}
	for i, line in text.states or {} do
		local word, meaning = string.match(line, "^([^:]+):%s*(.+)$")
		states[i] = ui.text({ ui.span(`{word}: `, "strong"), ui.span(meaning or "") })
	end
	return h.pop("help", title, words.nodes(
		words.plain(text.what),
		ui.node("col", { gap = "xs" }, { ui.text({ ui.span("What you can do", "muted strong") }), words.plain(text.can) }),
		ui.node("col", { gap = "xs" }, { ui.text({ ui.span("Example", "muted strong") }), words.plain(text.example) }),
		if text.states then ui.node("col", { gap = "xs" }, { ui.text({ ui.span("What the states mean", "muted strong") }), table.unpack(states) }) else nil,
		more,
		h.refresh()
	))
end

return about
