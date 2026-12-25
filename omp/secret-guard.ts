import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { secretToolCall } from "../src/secret-guard.mjs";

/** Stops a command that would print a password or key into the chat, and says what to do instead. */
export default function (pi: ExtensionAPI) {
	pi.on("tool_call", async (event, ctx) => {
		try {
			const reason = await secretToolCall(event.toolName, event.input, { cwd: ctx.cwd });
			if (reason) return { block: true, reason };
		} catch (error) {
			// A broken guard must never stop all work.
			pi.logger.warn("secret guard failed", { error: String(error) });
		}
	});
}
