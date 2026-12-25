import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { refusal, releaseIn, visibleForm } from "../src/release.mjs";

/** One release at a time: a second one waits instead of overlapping the first. */
export default function (pi: ExtensionAPI) {
	pi.on("tool_call", async event => {
		const command = event.input.command;
		if (event.toolName !== "bash" || typeof command !== "string") return;
		const reason = await refusal(command);
		if (reason) return { block: true, reason };
		const visible = visibleForm(command);
		if (releaseIn(command) && visible !== command)
			return { block: true, reason: `Other sessions could not see this release running. Run it as: ${visible}` };
	});
}
