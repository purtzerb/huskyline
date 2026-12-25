tern.on("message", function()
	for _, pane in tern.pane.list() do
		if string.sub(pane.program, 1, 10) == "huskyline." then
			tern.pane.write(pane.pane, tern.fs.read(tern.getenv("FAKED")))
		end
	end
	return true
end)
