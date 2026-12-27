-- Small words every pane writes the same way.

local ui = tern.ui
local words = {}

function words.count(n: number, one: string, many: string?): string
	return `{n} {if n == 1 then one else many or one .. "s"}`
end

function words.trim(text: string?): string
	return string.match(text or "", "^%s*(.-)%s*$") or ""
end

--- "today 14:05", "Fri, Dec 25, 14:05"
--- The time of day in milliseconds. It goes on while the Mac or the phone sleeps, which `tern.now()` does not.
function words.now(): number
	return os.time() * 1000
end

function words.when(ms: number): string
	local at = os.date("*t", ms // 1000)
	local now = os.date("*t")
	local clock = string.format("%02d:%02d", at.hour, at.min)
	return if at.yday == now.yday and at.year == now.year then `today {clock}` else `{os.date("%a, %b", ms // 1000)} {at.day}, {clock}`
end

function words.clock(ms: number): string
	return os.date("%H:%M", ms // 1000) :: string
end

function words.day(iso: string): string
	local y, m, d = string.match(iso, "^(%d+)-(%d+)-(%d+)")
	return if y then `{os.date("%a, %b", os.time({ year = tonumber(y), month = tonumber(m), day = tonumber(d), hour = 12 }))} {tonumber(d)}` else iso
end

function words.ago(ms: number): string
	local minutes = math.max(0, os.time() - ms // 1000) // 60
	if minutes < 1 then
		return "just now"
	elseif minutes < 60 then
		return `{minutes} min ago`
	elseif minutes < 1440 then
		return `{minutes // 60} h ago`
	end
	return `{words.count(minutes // 1440, "day")} ago`
end

function words.size(bytes: number): string
	local gb = bytes / 1024 ^ 3
	if gb >= 10 then
		return string.format("%.0f GB", gb)
	elseif gb >= 1 then
		return string.format("%.1f GB", gb)
	end
	return string.format("%.0f MB", bytes / 1024 ^ 2)
end

--- The parts that are there, with a dot between them.
function words.dots(parts: { any }, last: number?): string
	local there = {}
	for i = 1, last or table.maxn(parts) do
		if parts[i] and parts[i] ~= "" then
			table.insert(there, parts[i])
		end
	end
	return table.concat(there, " · ")
end

--- Other people's words are only ever drawn as plain text, never as Markdown or links.
function words.plain(text: string, style: string?): any
	return ui.text({ ui.span(text, style) })
end

function words.muted(text: string): any
	return words.plain(text, "muted")
end

--- The nodes that are there. A list with a hole in it loses what comes after the hole.
function words.nodes(...): { any }
	local there = {}
	for i = 1, select("#", ...) do
		local node = select(i, ...)
		if node then
			table.insert(there, node)
		end
	end
	return there
end

return words
