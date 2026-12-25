-- "Work": all there is to do in plain sentences: what is being worked on, what waits, what needs you, what was done today.
-- It only shows. A question opens in the Needs tab, where it is answered.

local ui = tern.ui
local words = require("./words")

local FIRST = 8

local jobs = { id = "jobs", label = "Work", title = "Work" }

function jobs.new()
	return {}
end

function jobs.load(vs, h, done)
	h.ask("workView", {}, function(data, problem)
		if data then
			-- Only what needs you can be tapped, and it stands on top, so nothing else moves it.
			local order = {}
			for i, row in data.needsYou do
				order[i] = row.id
			end
			local now = table.concat(order, " ")
			if vs.order and vs.order ~= now then
				h.moved("jobs")
			end
			vs.order, vs.data = now, data
		end
		done(problem)
	end)
end

local function line(key: string, row, h): any
	local about = words.dots({ row.project, (string.gsub(row.state, "%.$", "")), if row.since > 0 then words.when(row.since) else nil }, 3)
	local text = ui.node("col", { key = "text", gap = "xs", grow = 1, basis = 0 }, { words.plain(row.text), words.muted(about) })
	return ui.node("row", { key = key, gap = "sm", justify = "between", align = "center" }, words.nodes(
		text,
		if row.need then ui.button("Open", { key = "open", size = "sm", variant = "quiet", actions = { click = `need={row.need}` } }) else nil
	))
end

--- A heading with its rows: the first few, and the rest folded away.
local function part(key: string, title: string, rows, none: string?, h): any
	if #rows == 0 and not none then
		return nil
	end
	local nodes, more = { ui.rule(if #rows > 0 then `{title} · {#rows}` else title) }, {}
	for i, row in rows do
		table.insert(if i <= FIRST then nodes else more, line(`r{i}`, row, h))
	end
	if #rows == 0 then
		table.insert(nodes, words.muted(none :: string))
	elseif #more > 0 then
		table.insert(nodes, h.fold(`jobs-{key}`, `{#more} more`, more))
	end
	return ui.node("col", { key = key, gap = "md", max = { w = "90ch" } }, nodes)
end

function jobs.view(vs, h): { any }
	local data = vs.data
	local lists = {}
	for _, list in data.todos do
		if list.open > 0 then
			table.insert(lists, `{list.area} {list.open}`)
		end
	end
	local rest = data.more.done
	return words.nodes(
		h.head(
			if #data.needsYou > 0 then `{words.count(#data.needsYou, "thing")} for you` else "Nothing needs you",
			`{#data.now} being worked on`,
			{ h.refresh() },
			if #data.needsYou > 0 then "warning" else nil
		),
		part("you", "Needs you", data.needsYou, nil, h),
		part("now", "Now", data.now, "Nobody is working on anything.", h),
		part("waiting", "Waiting", data.waiting, nil, h),
		if #lists > 0 then ui.node("col", { key = "lists", gap = "sm" }, { ui.rule("Still on your lists"), words.muted(table.concat(lists, " · ")) }) else nil,
		part("done", "Done today", data.done, "Nothing yet.", h),
		if rest > 0 then words.muted(`and {words.count(rest, "smaller step")}`) else nil
	)
end

function jobs.tap() end

function jobs.act(_vs, h, act: string, value: string)
	if act == "need" then
		h.go("needs", value)
	end
end

return jobs
