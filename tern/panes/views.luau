-- Every tab of the pane and the views in it, in the order they stand on screen. A new view is a file beside this one and a
-- word here; `guide.md` says what a view is.

return {
	{ id = "today", label = "Today", icon = "home", views = { require("./today") } },
	{ id = "needs", label = "Needs", icon = "help", views = { require("./needs") } },
	{ id = "ideas", label = "Ideas", icon = "sparkle", views = { require("./ideas") } },
	{ id = "requests", label = "Requests", icon = "send", views = { require("./requests"), require("./jobs"), require("./agents"), require("./releases"), require("./chats") } },
	{ id = "todos", label = "Todos", icon = "list-checks", views = { require("./todos"), require("./project") } },
	{ id = "memory", label = "Memory", icon = "brain", views = { require("./memory"), require("./decisions") } },
	{ id = "system", label = "System", icon = "settings", views = { require("./machine"), require("./routines"), require("./plans"), require("./permissions"), require("./connections") } },
}
