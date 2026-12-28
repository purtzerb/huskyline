-- How a pane reaches Huskyline on this Mac. Panes never see an address or the key.

local PORT = tern.getenv("HUSKYLINE_PORT") or "4737"
local BASE = `http://127.0.0.1:{PORT}`
local DATA = tern.getenv("HUSKYLINE_DATA") or `{tern.getenv("HOME")}/.local/state/huskyline`
local TIMEOUT_MS = 20_000
--- When they ask for it anew, the server may have to look through every repo first.
local ANEW_MS = 120_000

--- The parts an answer has to have before a pane draws it. A new part a pane relies on goes in here. `huskyline smoke` asks the
--- server for each of these.
local PARTS = {
	needs = { "open", "snoozed", "ready", "doing", "doneToday", "history", "rejected" },
	todos = {},
	todoDetails = {},
	tabStarts = { "tabs" },
	requests = { "projects", "open", "done" },
	ideas = { "projects", "ideas", "reasons" },
	ideaOne = { "sections", "files", "talk", "changes", "versions", "links" },
	workView = { "now", "waiting", "needsYou", "done", "todos", "more" },
	tasks = {},
	work = { "chats", "copies", "tasks" },
	brief = { "sections" },
	agents = { "agents" },
	agentView = { "items" },
	workOne = { "done" },
	releaseOne = {},
	routines = { "settings", "forYou", "handled", "heldChanges", "routines", "reminders", "days", "timeline" },
	mapStatus = { "forLead", "unpushed", "overdue", "withheld", "waiting", "nights" },
	machine = { "forYou", "handled", "uses", "limits", "history", "fsevents", "lately" },
	trustView = { "projects", "alone", "preferences" },
	room = { "fits", "queue", "why" },
	plansView = { "verdict", "makers" },
	nightView = {},
	leads = { "leads" },
	projects = {},
	train = { "running", "coming", "entries", "projects", "names", "missing" },
}

--- What only the owner's pane asks for. A list that is missing is an empty one: the server is of another version for a moment.
local LISTS = {
	["/first/view"] = { "work", "offers", "screens" },
	["/owner/sources"] = { "sources" },
	["/owner/shows"] = { "shows" },
	["/owner/talk-list"] = { "talks" },
	["/ready/list"] = { "items" },
}

local function filled(path: string, value: any): any
	for _, name in if type(value) == "table" then LISTS[path] or {} else {} do
		if type(value[name]) ~= "table" then
			value[name] = {}
		end
	end
	return value
end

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

--- What is asked for there, or changed, stands in no view.
local QUIET = { "/ready/", "/owner/", "/chat-window/", "/along/" }

local server = {}

--- The last answer to each question, with the name the server gave it. What has not changed since is not sent again.
local known: { [string]: any } = {}
--- How long they waited for the first content of a view, told with the next question.
local waited: string? = nil

function server.waited(view: string, ms: number)
	waited = `{view}:{math.floor(ms)}`
end

--- After a command, what a pane put right by itself may differ from what the server said last, so all is sent once more, and
--- an answer that was on its way meanwhile is asked for again.
local era = 0
local function forget()
	known, era = {}, era + 1
end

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
			done(nil, "Huskyline is not answering.", false, not res.timed_out)
			return
		end
		if res.status == 304 then
			done(nil, nil, false, false, res.headers)
			return
		end
		local ok, value = pcall(tern.json.decode, res.body)
		if res.status == 200 and ok then
			done(filled(path, value), nil, false, false, res.headers)
		else
			done(nil, if ok and type(value) == "table" and value.error then tostring(value.error) else `Huskyline answered with error {res.status}.`, true)
		end
	end)
end

--- Asks for a view, which the server answers at once with what it knows. `how` is "look" while they see it, "quiet" while they
--- does not, and "fresh" for one that is read now. `done` gets as fifth `{ at, old, coming }`: from when it is, whether that is
--- worth a word, and whether a newer one is on its way.
local function look(path: string, how: string, headers: { [string]: string }, done)
	local before, asked_in = known[path], era
	headers["x-pane"], headers["x-have"], headers["x-first"] = how, before and before.rev, waited
	waited = nil
	post(path, {}, headers, if how == "fresh" then ANEW_MS else nil, function(value, problem, refused, gone, head)
		if problem then
			done(nil, problem, refused, gone)
			return
		end
		if era ~= asked_in or (value == nil and known[path] ~= before) then
			look(path, how, headers, done)
			return
		end
		if value == nil and before then
			value = before.value
		elseif not readable(string.match(path, "[^/]+$") :: string, value) then
			done(nil, "Huskyline gave an answer this pane cannot read.", true)
			return
		else
			known[path] = { rev = head["x-rev"], value = value }
		end
		done(value, nil, false, false, { at = tonumber(head["x-at"]), old = head["x-old"] ~= nil, coming = head["x-coming"] ~= nil })
	end)
end

--- What any program on this Mac may ask. `done(value, problem, refused, gone)`: `refused` when the server itself said no,
--- `gone` when there was none to ask, as while it starts again. A question without words of its own is for a view: see `look`.
function server.ask(method: string, body: any, done, timeout: number?, how: string?)
	if PARTS[method] and next(body) == nil then
		look(`/api/{method}`, how or "look", {}, done)
		return
	end
	post(`/api/{method}`, body, {}, timeout, function(value, problem, refused, gone)
		if not PARTS[method] or method == "todoDetails" then
			forget()
		end
		if not problem and not readable(method, value) then
			done(nil, "Huskyline gave an answer this pane cannot read.", true)
		else
			done(value, problem, refused, gone)
		end
	end)
end

--- What only the owner may do, called from a tap and from nowhere else, or what only they may see.
function server.as_owner(path: string, body: any, done, timeout: number?, how: string?)
	local secret = key()
	if not secret then
		done(nil, "Huskyline has not made its key yet. Try again in a moment.", true)
		return
	end
	local headers = { origin = BASE, ["x-needs-key"] = secret }
	if path == "/ready/list" then
		look(path, how or "look", headers, done)
		return
	end
	post(path, body, headers, timeout, function(...)
		-- These change nothing that a pane shows from an answer it was given before. Each other one makes all panes ask for everything
		-- once more, also for what is just on its way.
		if path ~= "/first/view" and not table.find(QUIET, string.match(path, "^/[^/]+/") :: string) then
			forget()
		end
		done(...)
	end)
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
