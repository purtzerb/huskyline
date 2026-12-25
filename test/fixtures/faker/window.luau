tern.command({
	id = "fake",
	title = "Fake",
	run = function(cx)
		cx.hosts:send(nil, {}):next(function() end)
	end,
})
