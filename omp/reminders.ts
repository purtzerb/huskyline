import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { WAIT, followChecks, loadLeft, waitsBeside } from "../src/reminders.mjs";

/** Speaks up at the moment an agent makes a mistake agents have made before. */
export default function (pi: ExtensionAPI) {
	let refused = new Set<string>();
	let checks = followChecks();

	const guarded = <T>(work: () => T): T | undefined => {
		try {
			return work();
		} catch (error) {
			// A broken reminder must never stop all work.
			pi.logger.warn("reminder failed", { error: String(error) });
		}
	};

	pi.on("session_switch", () => {
		checks = followChecks();
	});

	pi.on("assistant_message", event => {
		guarded(() => {
			refused = new Set(waitsBeside(event.message.content));
		});
	});

	pi.on("tool_call", event => {
		if (event.toolName === "wait" && refused.has(event.toolCallId)) return { block: true, reason: WAIT };
		const command = event.input.command;
		const reason = event.toolName === "bash" && typeof command === "string" ? guarded(() => loadLeft(command)) : null;
		if (reason) return { block: true, reason };
	});

	pi.on("tool_result", event => {
		guarded(() => checks.done(event.toolName, event.input, event.isError));
	});

	pi.on("message_end", (event, ctx) => {
		const { message } = event;
		if (message.role !== "assistant" || message.stopReason === "aborted" || message.stopReason === "error") return;
		// Only a last message is a report
		if (message.content.some(part => part.type === "toolCall")) return;
		const text = message.content.map(part => (part.type === "text" ? part.text : "")).join("\n");
		const content = guarded(() => checks.answer(text));
		if (!content) return;
		// What a subagent says last is all that reaches whoever started it
		const again = ctx.agent.kind === "sub" ? " Then write your whole report again, corrected: only your last message is passed on." : "";
		pi.sendMessage({ customType: "huskyline.reminder", content: content + again, display: true, attribution: "agent" }, { deliverAs: "aside", triggerTurn: true });
	});
}
