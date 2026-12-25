-- The button "Lead chat" on top of every tab. With one lead chat it opens that one; with several it shows which there are, where
-- something waits for the owner, and lets them make another.

local ui = tern.ui
local words = require("./words")

local leads = {}

function leads.new()
	return { list = {}, projects = {}, picked = {} }
end

--- Reading them looks at every chat, so it is asked for when the pane opens and when they refresh.
function leads.load(vs, h)
	h.ask("leads", {}, function(answer)
		if type(answer) == "table" and type(answer.leads) == "table" then
			vs.list = answer.leads
			h.render()
		end
	end, 60_000)
end

function leads.button(vs, h): any
	local waits = 0
	for _, lead in vs.list do
		waits += lead.waits
	end
	return ui.button("Lead chat", {
		key = "lead", icon = "sparkle", title = "Lead chat", busy = vs.busy ~= nil, badge = if waits > 0 and #vs.list > 1 then tostring(waits) else nil,
		actions = { click = if #vs.list > 1 then "pop=leads" else h.tap("leadchat", "open:") },
	})
end

function leads.pop(vs, h): any
	local nodes = {}
	for i, lead in vs.list do
		local about = if lead.main then "For everything" else table.concat(lead.projects, ", ")
		table.insert(nodes, ui.node("card", { key = `l{i}`, min = { w = 1 }, actions = { click = h.tap("leadchat", `open:{lead.name}`) } }, { ui.node("row", { gap = "sm", align = "center" }, words.nodes(
			ui.node("col", { gap = "xs", grow = 1, basis = 0 }, { words.plain(lead.name, "strong"), words.muted(words.dots({ about, if lead.open then "open" else "closed" }, 2)) }),
			if lead.waits > 0 then ui.badge(`{lead.waits} for you`, "warning") else nil
		)) }))
	end
	if not vs.making then
		table.insert(nodes, ui.button("New lead chat", { key = "new", icon = "plus", variant = "quiet", actions = { click = "leads=new" } }))
	else
		local taken, chips = {}, {}
		for _, lead in vs.list do
			for _, project in lead.projects do
				taken[project] = lead.name
			end
		end
		for i, project in vs.projects do
			chips[i] = ui.button(project, { key = `p{i}`, size = "sm", on = vs.picked[project] == true, icon = if vs.picked[project] then "check" else nil, disabled = if taken[project] then `{taken[project]} has it` else false, actions = { click = `leads=pick:{project}` } })
		end
		table.insert(nodes, ui.node("col", { key = "making", gap = "sm" }, words.nodes(
			words.muted("A lead chat of its own for some projects. The main one keeps the rest."),
			h.field("lead-name", { one = true, placeholder = "Its name" }),
			ui.node("row", { key = "projects", gap = "xs", wrap = true }, chips),
			if vs.trouble then words.plain(vs.trouble, "error") else nil,
			ui.button("Make it", { key = "make", variant = "primary", busy = vs.busy == "make", disabled = h.typed("lead-name") == "" or next(vs.picked) == nil, actions = { click = h.tap("leadchat", "make:") } })
		)))
	end
	return h.pop("leads", "Lead chats", nodes)
end

--- A block on the phone cannot open another one, so there they are told where it is.
local function told(h, opened: string, name: string)
	h.toast("success", if h.wide then opened else `{opened}. On the phone, tap “{name}” in Tern's own list of chats.`)
end

function leads.tap(vs, h, arg: string)
	local verb, name = string.match(arg, "^(%a+):(.*)$")
	if vs.busy then
		return
	end
	if verb == "open" then
		vs.busy = name
		h.ask("leadOpen", if name ~= "" then { lead = name } else {}, function(answer, problem)
			vs.busy = nil
			if problem then
				h.toast("error", problem)
			else
				h.close_pop()
				told(h, answer.opened, if name ~= "" then name else "Lead chat")
			end
			h.render()
		end, 60_000)
	elseif verb == "make" then
		local projects = tern.json.array({})
		for project in vs.picked do
			table.insert(projects, project)
		end
		table.sort(projects)
		vs.busy, vs.trouble = "make", nil
		h.stop_typing()
		h.ask("leadNew", { name = h.typed("lead-name"), projects = projects }, function(answer, problem)
			vs.busy, vs.trouble = nil, problem
			if answer then
				h.clear("lead-name")
				vs.making, vs.picked = false, {}
				h.close_pop()
				told(h, answer.opened or `{answer.lead} was created, but did not open: {answer.notOpened}`, answer.lead)
				leads.load(vs, h)
			end
			h.render()
		end, 60_000)
	end
end

function leads.act(vs, h, arg: string)
	local verb, project = string.match(arg, "^(%a+):?(.*)$")
	if verb == "new" then
		vs.making = true
		h.ask("projects", {}, function(list)
			vs.projects = { "Huskyline" }
			for i, one in list or {} do
				table.insert(vs.projects, i, one.name)
			end
			h.render()
		end)
	elseif verb == "pick" then
		vs.picked[project] = if vs.picked[project] then nil else true
	end
end

return leads
