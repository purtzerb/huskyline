-- Every tab of the pane and the views in it, in the order they stand on screen. A new view is a file beside this one and a
-- word here; `guide.md` says what a view is. Each view has one word in the row on top of its tab, except one that is `behind`
-- another, which leads to it. Views with the same `under` share a word.

local naming = require("./name")

return {
	{ id = "today", label = "Today", icon = "home", views = { require("./today") } },
	{ id = "needs", label = "Needs", icon = "help", views = { require("./needs") } },
	-- The heart of it: the lead chat. While its window is off a tap brings it up in Tern, and they stay where they are.
	{ id = "chat", label = "Chat", icon = "message", heart = true, views = if naming.has("chatWindow") then { require("./chat"), require("./subjects") } else {} },
	{ id = "ideas", label = "Ideas", icon = "sparkle", views = { require("./ideas") } },
	{ id = "work", label = "Work", icon = "send", views = { require("./requests"), require("./todos"), require("./agents"), require("./releases"), require("./jobs"), require("./chats"), require("./project") } },
	-- No place in the bar: the gear at the top of every page. Its first page is a plain list of the others.
	{ id = "system", label = "System", icon = "gear", gear = true, views = { require("./system"), require("./machine"), require("./routines"), require("./plans"), require("./permissions"), require("./connections"), require("./memory"), require("./decisions") } },
}
