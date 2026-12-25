-- How a pane reaches Huskyline on this Mac. Panes never see an address or the key.

local PORT = tern.getenv("HUSKYLINE_PORT") or "4727"
local BASE = `http://127.0.0.1:{PORT}`
local DATA = tern.getenv("HUSKYLINE_DATA") or `{tern.getenv("HOME")}/.local/state/huskyline`
local TIMEOUT_MS = 20_000

--- The parts an answer has to have before a pane draws it. A new part a pane relies on goes in here.
local PARTS = {
	needs = { "open", "snoozed", "ready", "history", "rejected", "lead" },
	todos = {},
	workView = { "now", "waiting", "needsYou", "done", "todos", "more" },
	tasks = {},
	work = { "chats", "copies", "tasks" },
	brief = { "sections" },
	inbox = { "today", "notChecked", "catchingUp", "notOpened", "leftOut" },
	routines = { "settings", "problems", "heldChanges", "routines", "reminders", "days", "timeline" },
	mapStatus = { "forLead", "unpushed", "overdue", "withheld", "waiting", "nights" },
	machine = { "findings", "uses", "limits", "history", "fsevents", "lately" },
	room = { "fits", "queue", "why" },
}

local function readable(method: string, value: any): boolean
	local parts = PARTS[method]
	if not parts then
		return true
	end
	if type(value) ~= "table" then
		return false
	end
	for _, part in parts do
		if type(value[part]) ~= "table" then
			return false
		end
	end
	return true
end

local server = {}

--- The key that tells the owner's own pages and panes apart from other programs. Read each time it is needed and never kept,
--- shown, logged or saved.
local function key(): string?
	local ok, text = pcall(tern.fs.read, `{DATA}/needs-page-key`, 64)
	return if ok and #text == 48 then text else nil
end

local function post(path: string, body: any, headers: { [string]: string }, timeout: number?, done)
	headers["content-type"] = "application/json"
	tern.fetch(BASE .. path, {
		method = "POST",
		headers = headers,
		body = if next(body) == nil then "{}" else tern.json.encode(body),
		timeout_ms = timeout or TIMEOUT_MS,
	}, function(res)
		if res.error then
			done(nil, "Huskyline does not answer.", false, not res.timed_out)
			return
		end
		local ok, value = pcall(tern.json.decode, res.body)
		if res.status == 200 and ok then
			done(value, nil, false)
		else
			done(nil, if ok and type(value) == "table" and value.error then tostring(value.error) else `Huskyline answered with error {res.status}.`, true)
		end
	end)
end

--- What any program on this Mac may ask. `done(value, problem, refused, gone)`: `refused` when the server itself said no,
--- `gone` when there was none to ask, as while it starts again.
function server.ask(method: string, body: any, done, timeout: number?)
	post(`/api/{method}`, body, {}, timeout, function(value, problem, refused, gone)
		if not problem and not readable(method, value) then
			done(nil, "Huskyline gave an answer this pane cannot read.", true)
		else
			done(value, problem, refused, gone)
		end
	end)
end

--- What only the owner may do. Called from a tap and from nowhere else.
function server.as_owner(path: string, body: any, done, timeout: number?)
	local secret = key()
	if not secret then
		done(nil, "Huskyline has not made its key yet. Try again in a moment.", true)
		return
	end
	post(path, body, { origin = BASE, ["x-needs-key"] = secret }, timeout, done)
end

function server.page(path: string): string
	return BASE .. path
end

--- A word nobody else on this Mac can guess: the key is in it, and cannot be read back out of it.
function server.secret_word(salt: string): string?
	local secret = key()
	return if secret then string.sub(tern.sha256(`{secret}|{salt}|{os.time()}|{os.clock()}|{math.random()}`), 1, 32) else nil
end

--- Starts Huskyline when it is not running.
function server.start(done: () -> ())
	tern.process.run({ "node", `{tern.plugin.dir}/../src/cli.mjs`, "up" }, { timeout_ms = 15_000 }, function()
		done()
	end)
end

return server
