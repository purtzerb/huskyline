-- Your chats, code copies and batches. Reading them takes the server many seconds, so all panes share one reading.

local server = require("./server")

local FRESH_MS = 900_000
--- After a failure of the server's the clock waits this long. Asking at once would keep it at it without a pause.
local FAILED_MS = 180_000

local work = {}
local known: { value: any, problem: string?, at: number, gone: boolean? }? = nil
local waiting: { any }? = nil
--- Something changed while a reading was under way, so its answer is old before it comes.
local old = false

local function ask()
	old = false
	server.ask("work", {}, function(value, problem, _, gone)
		if old then
			ask()
			return
		end
		known = { value = value or (known and known.value), problem = problem, at = tern.now(), gone = gone }
		local all = waiting :: { any }
		waiting = nil
		for _, one in all do
			one(value, problem, gone)
		end
	end, 120_000)
end

--- `done(value, problem, gone)` gets what is known while it is fresh enough, else a new reading. With `now` always one that
--- began after this call.
function work.read(now: boolean, done)
	if not now and not waiting and known and not known.gone and tern.now() - known.at < (if known.problem then FAILED_MS else FRESH_MS) then
		done(known.value, known.problem)
		return
	end
	if waiting then
		table.insert(waiting, done)
		old = old or now
		return
	end
	waiting = { done }
	ask()
end

--- For who changed a chat or a copy and has put that right in what is shown already.
function work.changed()
	old = waiting ~= nil
end

return work
