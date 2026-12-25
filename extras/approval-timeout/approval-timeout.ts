import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";

const WAIT_MS = Number(process.env.APPROVAL_WAIT_MS ?? 5 * 60_000);

/** A popup nobody answers counts as "no", so a session keeps working on everything else while its user is away. */
export default function (pi: ExtensionAPI) {
	const timers = new Map<string, NodeJS.Timeout>();

	pi.on("tool_approval_requested", (event, ctx) => {
		if (!event.answerable) return;
		timers.set(
			event.approvalId,
			setTimeout(() => {
				timers.delete(event.approvalId);
				ctx.resolveToolApproval(event.approvalId, "deny");
			}, WAIT_MS),
		);
	});

	pi.on("tool_approval_resolved", event => {
		clearTimeout(timers.get(event.approvalId));
		timers.delete(event.approvalId);
	});
}
