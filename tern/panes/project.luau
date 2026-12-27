-- "New project": connects a folder the owner has, or makes a new one.

local ui = tern.ui
local words = require("./words")

local project = { id = "project", behind = "todos", label = "New project", title = "New project", icon = "plus" }

function project.new()
	return { data = {} }
end

function project.load(_vs, _h, done)
	done(nil)
end

function project.view(vs, h): { any }
	return { h.head("New project"), ui.node("col", { key = "form", gap = "md", max = { w = "80ch" } }, words.nodes(
		h.field("project-name", { one = true, placeholder = "Name" }),
		h.field("project-folder", { one = true, placeholder = "Folder (or leave it empty)", below = "do" }),
		h.field("project-about", { one = true, placeholder = "What is it, in one sentence?", below = "do" }),
		words.muted("A folder you already have is connected as it is. A new one starts with git and an empty todo list."),
		if vs.trouble then words.plain(vs.trouble, "error") else nil,
		ui.node("row", { key = "do" }, { ui.button("Add project", { variant = "primary", icon = "plus", busy = vs.busy, disabled = h.typed("project-name") == "", actions = { click = h.tap("project") } }) })
	)) }
end

function project.tap(vs, h, verb: string)
	if verb == "project" and h.typed("project-name") ~= "" and not vs.busy then
		vs.busy, vs.trouble = true, nil
		h.stop_typing()
		h.ask("projectAdd", { name = h.typed("project-name"), folder = h.typed("project-folder"), about = h.typed("project-about") }, function(made, problem)
			vs.busy, vs.trouble = nil, problem
			if made then
				h.clear("project-name")
				h.clear("project-folder")
				h.clear("project-about")
				h.reload("todos")
				h.go("todos")
				h.toast("success", if made.created then `Created {made.name} in {made.folder}` else `Connected {made.name}: {words.count(made.repos, "repo")}`)
			end
			h.render()
		end, 60_000)
	end
end

function project.act() end

function project.enter(_vs, _h, name: string): boolean
	return name == "project-name" or name == "project-folder" or name == "project-about"
end

return project
