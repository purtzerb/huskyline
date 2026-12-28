-- Small words every pane writes the same way.

local ui = tern.ui
local words = {}

function words.count(n: number, one: string, many: string?): string
	return `{n} {if n == 1 then one else many or one .. "s"}`
end

function words.trim(text: string?): string
	return string.match(text or "", "^%s*(.-)%s*$") or ""
end

--- What was said, and the files that went along with it, which the server keeps below the words (src/sent-along.mjs).
words.ONLY = "Look at what I sent along."

--- The files that are named in a text, each on a line of its own.
function words.files(text: string): { string }
	local files = {}
	for path in string.gmatch(`\n{text}`, "\nFile: (/[^\n]*/chat%-pictures/%x+[^/\n]*)") do
		table.insert(files, path)
	end
	return files
end

function words.sent(text: string?): (string, { string })
	local all = text or ""
	local from, to = string.find(all, "\n?%[Sent along[^%]\n]*%]\n")
	if not from then
		return all, {}
	end
	local files = words.files(string.sub(all, to))
	local own = string.sub(all, 1, from - 1)
	return if own == words.ONLY and #files > 0 then "" else own, files
end

--- Whether this is what they sent, by its words alone.
function words.has(said: string, text: string): boolean
	local own = words.sent(said)
	return own == words.sent(text) or (own == "" and text == words.ONLY)
end

--- The time of day in milliseconds. It goes on while the Mac or the phone sleeps, which `tern.now()` does not.
function words.now(): number
	return os.time() * 1000
end

--- "6:32 PM", as on their phone.
function words.clock(ms: number): string
	return (string.gsub(os.date("%I:%M %p", ms // 1000) :: string, "^0", ""))
end

--- The same for a time that is written "18:32".
function words.oclock(time: string): string
	local h, m = string.match(time, "^(%d+):(%d+)$")
	local hour = tonumber(h)
	return if hour then `{(hour + 11) % 12 + 1}:{m} {if hour % 24 < 12 then "AM" else "PM"}` else time
end

--- And back: "10 PM", "10:30 pm" or "22:00" as "22:00". What is no time stays as it is.
function words.time24(text: string): string
	local h, m, half = string.match(string.lower(words.trim(text)), "^(%d%d?):?(%d*)%s*([ap]?)%.?m?%.?$")
	local hour = tonumber(h)
	if not hour or hour > 23 or (half ~= "" and (hour == 0 or hour > 12)) then
		return text
	end
	return string.format("%02d:%s", if half == "" then hour else hour % 12 + (if half == "p" then 12 else 0), if m == "" then "00" else m)
end

--- "today 6:32 PM", "Fri, Dec 25, 6:32 PM"
function words.when(ms: number): string
	local at = os.date("*t", ms // 1000)
	local now = os.date("*t")
	local clock = words.clock(ms)
	return if at.yday == now.yday and at.year == now.year then `today {clock}` else `{os.date("%a, %b", ms // 1000)} {at.day}, {clock}`
end

--- A time on this clock that is written "2027-01-04T08:00:00", in milliseconds.
function words.at(text: string): number?
	local y, m, d, hour, min, sec = string.match(text, "^(%d+)-(%d+)-(%d+)T(%d+):(%d+):(%d+)$")
	return if y then os.time({ year = tonumber(y), month = tonumber(m), day = tonumber(d), hour = tonumber(hour), min = tonumber(min), sec = tonumber(sec) }) * 1000 else nil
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
function words.plain(text: string?, style: string?): any
	return ui.text({ ui.span(text or "", style) })
end

function words.muted(text: string?): any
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

--- How far something is, place by place: a mark, where, and how it stands there. The same on every page.
local MARKS = { done = { "check", "success" }, wait = { "clock", "muted" }, off = { "minus", "warning" }, some = { "minus", "warning" }, bad = { "warn", "error" }, unknown = { "help", "warning" } }
local WAY_TONES = { everyone = "success", some = "success", off = "warning", unknown = "warning" }
function words.way_tone(way: any?): string
	return if way then WAY_TONES[way.key] or "muted" else "muted"
end

function words.way(steps: { any }): any
	local list = {}
	for i, step in steps do
		local mark = MARKS[step.state] or MARKS.unknown
		list[i] = ui.node("row", { key = `step{i}`, gap = "sm", align = "start" }, {
			ui.node("icon", { name = mark[1], tone = mark[2] }),
			ui.node("col", { key = "text", gap = "none", grow = 1, basis = 0 }, { words.plain(step.place, "strong"), words.muted(step.text) }),
		})
	end
	return ui.node("col", { key = "way", gap = "sm" }, list)
end

--- What agents and omp write is Markdown. A picture in it would be fetched from wherever it says.
function words.markdown(text: string): any
	local s = string.gsub(text, "!%[", "!\\[")
	return ui.md((string.gsub(s, "<([Ii][Mm][Gg]%f[%s/>])", "&lt;%1")), { run = false })
end

--- Of a talk only its end is read, so each new message would take one away at the top, and all that is drawn would move up under whoever
--- reads there. What was there stays: `new` gets those of `old` that came before it, and the answer is how many. `most` is all there may be.
function words.kept(old: { any }?, new: { any }, most: number): number
	local first = new[1] and new[1].id
	for i, one in if first then old or {} else {} do
		if one.id == first then
			local n = math.min(i - 1, math.max(0, most - #new))
			for k = 1, n do
				table.insert(new, k, (old :: any)[i - 1 - n + k])
			end
			return n
		end
	end
	return 0
end

--- In one line of a card the stars and backticks of Markdown would stand there as they are.
function words.unmarked(text: string): string
	return (string.gsub(string.gsub(text, "%*%*", ""), "`", ""))
end

return words
