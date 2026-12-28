-- What the owner calls all of this, from `appName` in the settings. Ids, folders, commands and what is stored keep their name; the
-- window and the pane say this one.

local STORED = "Huskyline"

local function read(): any
	local root = `{tern.plugin.dir}/..`
	local own = tern.getenv("HUSKYLINE_CONFIG")
	local home = tern.getenv("HUSKYLINE_HOME")
	for _, file in if own then { own } elseif home then { `{home}/config.json` } else { `{root}/config.json`, `{tern.getenv("HOME")}/.config/huskyline/config.json` } do
		local there, text = pcall(tern.fs.read, file, 2 * 1024 * 1024)
		if there then
			local sound, settings = pcall(tern.json.decode, text)
			return if sound and type(settings) == "table" then settings else {}
		end
	end
	return {}
end

local settings = read()
local name = { app = if type(settings.appName) == "string" then settings.appName else "Huskyline" }

--- Whether a part that is off by itself was turned on in the settings. A change shows once Tern loads the plugin again.
function name.has(feature: string): boolean
	return type(settings.features) == "table" and settings.features[feature] == true
end

--- A text as they read it. The app at Slack and the helper for Mail are really called that, and keep it.
function name.shown(text: string): string
	if not string.find(text, STORED, 1, true) then
		return text
	end
	return (string.gsub(text, `%f[%w]{STORED}%f[%W]([^%w]?%w*)`, function(after)
		return if after == " reader" or after == " Mail" then nil else name.app .. after
	end))
end

--- Whether a text has what they look for, under whichever name they type.
function name.finds(text: string, find: string): boolean
	local low = string.lower(text)
	if string.find(low, find, 1, true) then
		return true
	end
	return string.find((string.gsub(low, string.lower(STORED), string.lower(name.app))), find, 1, true) ~= nil
end

--- What does something, or is typed by them, is left as it is.
local KEPT = { actions = true, value = true, active = true, key = true, id = true, href = true, src = true, blob = true, url = true }
local function props(of)
	for key, value in of do
		if type(value) == "string" and not KEPT[key] then
			local text = name.shown(value)
			if text ~= value then
				of[key] = text
			end
		elseif type(value) == "table" and not KEPT[key] then
			props(value)
		end
	end
end

--- All the words of a view, in place, right before it is drawn.
function name.view(node: any): any
	if type(node) ~= "table" then
		return node
	end
	-- What a yes covers is drawn letter for letter.
	if node.p and node.p.exact then
		node.p.exact = nil
		return node
	end
	if node.p then
		local typed = (node.k == "input" or node.k == "editor") and node.p.text
		props(node.p)
		if typed then
			node.p.text = typed
		end
	end
	for _, child in node.c or {} do
		name.view(child)
	end
	return node
end

return name
