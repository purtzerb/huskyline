-- The cards on Today and on Decide, in the order they stand there. A card is a file beside this one; `guide.md` says what it is.

local cards = { today = { require("./ready") }, decide = { require("./night") } }

function cards.new(list, saved)
	local all = {}
	for _, card in list do
		all[card.id] = card.new(saved and saved[card.id])
	end
	return all
end

function cards.save(list, all)
	local kept = {}
	for _, card in list do
		kept[card.id] = card.save and card.save(all[card.id])
	end
	return kept
end

--- What a card may use: the same as a view, with taps that find their way back to it.
function cards.own(h, card)
	return setmetatable({
		tap = function(verb: string, arg: string?)
			return h.tap("card", `{card.id}:{verb}:{arg or ""}`)
		end,
		act = function(verb: string, arg: string?)
			return `card={card.id}:{verb}:{arg or ""}`
		end,
	}, { __index = h })
end

--- A card that has nothing, or cannot be read, is not there. It never holds up the page.
function cards.load(list, all, h, asked: boolean)
	for _, card in list do
		card.load(all[card.id], cards.own(h, card), h.render, asked)
	end
end

function cards.draw(list, all, h): { any }
	local nodes = {}
	for _, card in list do
		local node = card.card(all[card.id], cards.own(h, card))
		if node then
			table.insert(nodes, tern.ui.node("col", { key = `card-{card.id}` }, { node }))
		end
	end
	return nodes
end

--- Hands a tap to the card it is for.
function cards.to(list, all, h, what: string, arg: string)
	local id, verb, rest = string.match(arg, "^([%w%-]+):([%a_]+):(.*)$")
	for _, card in list do
		if card.id == id and card[what] then
			card[what](all[id], cards.own(h, card), verb, rest)
		end
	end
end

return cards
