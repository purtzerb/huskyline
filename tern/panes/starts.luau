-- What a tab without content offers: what was found, why, and one button. The server says it (`tabStarts`), and says nothing for a
-- tab that has content.

local ui = tern.ui
local words = require("./words")

local TIMEOUT_MS = 60_000
--- These read mail and chats and may cost, so only a tap in this pane does them.
local MEMORY = { memoryCount = "count", memoryRead = "read", memoryStop = "stop" }

local starts = {}

function starts.new()
	return { tabs = {} }
end

function starts.load(vs, h)
	h.ask("tabStarts", {}, function(answer)
		if type(answer) == "table" and type(answer.tabs) == "table" then
			vs.tabs, vs.step = answer.tabs, answer.step
			h.render()
		end
	end, TIMEOUT_MS)
end

function starts.card(vs, h, id: string): any?
	local one = vs.tabs[id]
	-- Later on nobody at work is no news, and the page says it already.
	if type(one) ~= "table" or (id == "agents" and vs.step == "done") then
		return nil
	end
	local at = `{one.does}:{one.arg or ""}`
	local progress = one.progress
	local button: any = ui.button(one.button, { key = "go", variant = if one.does == "memoryStop" then "default" else "primary", busy = vs.busy, actions = {
		click = if one.does == "lead" then h.tap("leadchat", "open:") elseif MEMORY[one.does] then h.tap("starts", at) else `starts={at}`,
	} })
	if one.does == "todo" then
		-- The field to write one in stands right below. Without a project there is none.
		local todos = h.state("todos")
		button = if todos.data and #todos.data > 0 then nil else ui.button("Add a project first", { key = "go", variant = "primary", actions = { click = "starts=go:project" } })
	end
	return ui.node("card", { key = "start", min = { w = 1 } }, { ui.node("col", { key = "in", gap = "sm" }, words.nodes(
		words.plain(one.found, "strong"),
		words.plain(one.why),
		if progress and progress.of > 0 then ui.progress(progress.done / progress.of) else nil,
		ui.node("row", { key = "do", gap = "sm", align = "center", wrap = true }, words.nodes(
			button,
			if one.cost then words.muted(`Takes {one.cost}`) else nil
		))
	)) })
end

--- A question made up to be tried. Nothing of it is kept.
function starts.sample(vs, h): any
	return h.pop("sample", "Just a test", words.nodes(
		words.plain("Print 100 or 500 cards?", "title"),
		words.plain("500 cost only a little more, and they will last the year."),
		ui.node("row", { key = "do", gap = "sm", wrap = true }, {
			ui.button("500 · recommended", { key = "a", variant = "primary", actions = { click = "starts=tried:500" } }),
			ui.button("100", { key = "b", actions = { click = "starts=tried:100" } }),
		}),
		if vs.tried then words.plain(`You said {vs.tried}. If this were real, the lead would now proceed.`, "success") else words.muted("Tap one. Nobody is told, and nothing is kept.")
	))
end

function starts.act(vs, h, value: string)
	local does, arg = string.match(value, "^(%a+):(.*)$")
	if does == "go" then
		h.go(arg)
	elseif does == "offer" or does == "offers" then
		h.go("first", `offer:{arg}`)
	elseif does == "branches" then
		h.go("first", "screen:projects")
	elseif does == "todos" then
		h.go("first", "screen:todos")
	elseif does == "sample" then
		vs.tried = nil
		h.show_pop("sample")
	elseif does == "tried" then
		vs.tried = arg
	end
end

function starts.tap(vs, h, value: string)
	local what = MEMORY[string.match(value, "^(%a+)")]
	if not what or vs.busy then
		return
	end
	vs.busy = true
	h.as_owner("/first/memory", { ["do"] = what }, function(_, problem)
		vs.busy = nil
		if problem then
			h.toast("error", problem)
		end
		starts.load(vs, h)
		h.render()
	end, TIMEOUT_MS)
end

--- While mail is being read, how far it is changes every few seconds.
function starts.follow(vs, h)
	local memory = vs.tabs.memory
	if type(memory) == "table" and memory.progress then
		starts.load(vs, h)
	end
end

return starts
