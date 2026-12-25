import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { heavyRefusal } from "../src/heavy-guard.mjs";

/** Whole suites and builds go through the queue, and nothing heavy starts beside a release. */
export default function (pi: ExtensionAPI) {
	pi.on("tool_call", async (event, ctx) => {
		const command = event.input.command;
		if (event.toolName !== "bash" || typeof command !== "string") return;
		try {
			const reason = await heavyRefusal(command, { cwd: event.input.cwd ?? ctx.cwd });
			if (reason) return { block: true, reason };
		} catch (error) {
			// A broken guard must never stop all work.
			pi.logger.warn("heavy guard failed", { error: String(error) });
		}
	});
}
