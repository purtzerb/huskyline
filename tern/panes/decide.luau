-- "Decide": all that waits for the owner's word. The questions and approvals are the Needs list (needs.luau), which answers them in its own
-- way; beside them stand the reviews, films and pictures that ask something (look.luau) and the jobs for the night. Its id is still
-- "needs", as links, notices and other pages lead there by that.

local ui = tern.ui
local cards = require("./cards")
local look = require("./look")
local needs = require("./needs")

local decide = setmetatable({ id = "needs", label = "Decide", title = "Decide" }, { __index = needs })

function decide.new(saved)
	local vs = needs.new(saved)
	vs.cards = cards.new(cards.decide)
	return vs
end

function decide.load(vs, h, done, asked: boolean)
	vs.look = h.look()
	look.load(vs.look, h, h.render)
	cards.load(cards.decide, vs.cards, h, asked)
	needs.load(vs, h, done)
end

function decide.count(vs): number?
	local own = needs.count(vs)
	return if own or vs.look then (own or 0) + (if vs.look then look.asking(vs.look) else 0) else nil
end

--- The lines of a review are a page of their own.
function decide.inner(vs): string?
	return vs.review
end

function decide.way_back(vs, h): any?
	return if vs.review then ui.node("row", { key = "back-row" }, { ui.button("Decide", { key = "back", icon = "arrow-left", variant = "quiet", actions = { click = "review=" } }) }) else nil
end

function decide.view(vs, h): { any }
	local shown = h.look()
	vs.look = shown
	if vs.review then
		local nodes = look.review(shown, h, vs.review)
		if nodes then
			return nodes
		elseif shown.shape then
			return { ui.node("empty", { key = "gone", icon = "check", title = "This is no longer here" }) }
		end
		return { ui.node("shimmer", { key = "waits", text = "Looking it up…" }) }
	end
	if vs.deck then
		local card, left = look.next(shown, h, vs.deck)
		return needs.view(vs, h, { card = card, left = left })
	end
	local all = look.decide(shown, h)
	local count, tonight = #all.asks, cards.draw(cards.decide, vs.cards, h)
	table.move(tonight, 1, #tonight, count + 1, all.asks)
	return needs.view(vs, h, { count = count, asks = all.asks, held = all.held, earlier = all.earlier })
end

function decide.tap(vs, h, verb: string, arg: string)
	if verb == "card" then
		cards.to(cards.decide, vs.cards, h, "tap", arg)
	else
		needs.tap(vs, h, verb, arg)
	end
end

function decide.act(vs, h, verb: string, arg: string)
	if verb == "card" then
		cards.to(cards.decide, vs.cards, h, "act", arg)
	elseif verb == "review" then
		h.stop_typing()
		local shown = h.look()
		vs.review, shown.part, shown.times = if arg ~= "" then arg else nil, nil, nil
	elseif verb == "part" then
		h.look().part, h.look().times = arg, nil
	else
		needs.act(vs, h, verb, arg)
	end
end

--- Another page leads here: to a question, or to the lines of a review.
function decide.pick(vs, h, id: string)
	if string.match(id, "^show%-") then
		local parts = true
		for _, show in h.look().shows do
			parts = if show.id == id then show.parts ~= nil else parts
		end
		-- One without lines has its answers on its card.
		decide.act(vs, h, "review", if parts then id else "")
		vs.deck = nil
		if not parts then
			h.start_at(`open.ask-{id}`)
		end
	else
		vs.review = nil
		needs.pick(vs, h, id)
	end
end

function decide.key(vs, h, key): boolean
	return not vs.review and needs.key(vs, h, key)
end

return decide
