-- The text of one field. Tern draws a field and hands over keys and edits; the text itself is kept here.
-- Tern counts places in UTF-16 units, Luau in bytes.

local field = {}
local UNDO_STEPS = 100
--- As many as the server takes of an answer.
local MOST = 4000

export type Field = { text: string, cursor: number, before: { { text: string, cursor: number } } }

function field.new(text: string?): Field
	local value = text or ""
	return { text = value, cursor = field.length(value), before = {} }
end

function field.length(text: string): number
	local units = 0
	for _, code in utf8.codes(text) do
		units += if code > 0xFFFF then 2 else 1
	end
	return units
end

--- The byte behind which `at` units stand.
local function byte_of(text: string, at: number): number
	local units = 0
	for start, code in utf8.codes(text) do
		units += if code > 0xFFFF then 2 else 1
		if units > at then
			return start - 1
		end
	end
	return #text
end

local function replace(f: Field, from: number, to: number, with: string, cursor: number?)
	local room = MOST - (field.length(f.text) - (to - from))
	if #with > room and field.length(with) > room then
		with = string.sub(with, 1, byte_of(with, math.max(room, 0)))
		cursor = nil
	end
	table.insert(f.before, { text = f.text, cursor = f.cursor })
	if #f.before > UNDO_STEPS then
		table.remove(f.before, 1)
	end
	f.text = string.sub(f.text, 1, byte_of(f.text, from)) .. with .. string.sub(f.text, byte_of(f.text, to) + 1)
	f.cursor = cursor or from + field.length(with)
end

--- An edit Tern made: a correction of the phone's keyboard, a word deleted, a caret put somewhere. False when it was
--- made to a text that is no longer there.
function field.edit(f: Field, ev): boolean
	if ev.len ~= field.length(f.text) then
		return false
	end
	if ev.from == ev.to and ev.text == "" then
		f.cursor = ev.cursor
	else
		replace(f, ev.from, ev.to, ev.text, ev.cursor)
	end
	return true
end

function field.undo(f: Field)
	local last = table.remove(f.before)
	if last then
		f.text, f.cursor = last.text, last.cursor
	end
end

function field.put(f: Field, text: string)
	replace(f, 0, field.length(f.text), text)
end

--- What belongs to the character before it: joiners, accents, skin tones, variation marks.
local function hangs_on(code: number): boolean
	return code == 0x200D or (code >= 0xFE00 and code <= 0xFE0F) or (code >= 0x0300 and code <= 0x036F) or (code >= 0x1F3FB and code <= 0x1F3FF)
end

--- Units from the start to the character left of `at`.
local function left_of(text: string, at: number): number
	local codes = {}
	local units = 0
	for _, code in utf8.codes(text) do
		if units >= at then
			break
		end
		table.insert(codes, code)
		units += if code > 0xFFFF then 2 else 1
	end
	local i = #codes
	while i > 0 do
		units -= if codes[i] > 0xFFFF then 2 else 1
		if not hangs_on(codes[i]) and codes[i - 1] ~= 0x200D then
			break
		end
		i -= 1
	end
	return math.max(units, 0)
end

local function right_of(text: string, at: number): number
	local units = 0
	local joined = false
	for _, code in utf8.codes(text) do
		if units > at and not hangs_on(code) and not joined then
			return units
		end
		joined = code == 0x200D and units >= at
		units += if code > 0xFFFF then 2 else 1
	end
	return units
end

--- One key. False when it does nothing in a field.
function field.key(f: Field, key): boolean
	local name = key.name
	if name == "backspace" then
		if f.cursor > 0 then
			replace(f, left_of(f.text, f.cursor), f.cursor, "")
		end
	elseif name == "delete" then
		replace(f, f.cursor, right_of(f.text, f.cursor), "")
	elseif name == "enter" then
		replace(f, f.cursor, f.cursor, "\n")
	elseif name == "left" then
		f.cursor = left_of(f.text, f.cursor)
	elseif name == "right" then
		f.cursor = right_of(f.text, f.cursor)
	elseif name == "home" or name == "up" then
		f.cursor = 0
	elseif name == "end" or name == "down" then
		f.cursor = field.length(f.text)
	elseif key.text and not (key.ctrl or key.meta) then
		local text = string.gsub(key.text, "\r\n?", "\n")
		replace(f, f.cursor, f.cursor, text)
	else
		return false
	end
	return true
end

return field
