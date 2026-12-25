-- A picture that lies on this Mac, shown in a pane.

local ui = tern.ui

--- A larger one is left to its path.
local MOST = 4 * 1024 * 1024
local KINDS = { png = "image/png", jpg = "image/jpeg", jpeg = "image/jpeg", gif = "image/gif", webp = "image/webp" }

local pictures = {}

--- `kept` holds those already read, by path. Nil when it cannot be shown.
function pictures.show(kept, h, path: string): any?
	local blob = kept[path]
	if blob == nil then
		local ok, bytes = pcall(tern.fs.read, path, MOST)
		local kind = KINDS[string.lower(string.match(path, "%.(%a+)$") or "")]
		blob = if ok and bytes and kind then h.blob(bytes, kind) else false
		kept[path] = blob
	end
	return if blob then ui.node("image", { key = "picture", blob = blob, alt = "What came out", max = { h = "16lines" } }) else nil
end

return pictures
