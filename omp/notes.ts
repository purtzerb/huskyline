import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { takeNotes } from "../src/talk.mjs";

const LOOK_EVERY_MS = 60_000;

/** Shows what Huskyline noted for this chat, such as a server it ended. The chat reads it with its next turn; none is started for it. */
export default function (pi: ExtensionAPI) {
	let looking = false;
	pi.on("session_start", (_event, ctx) => {
		if (ctx.agent.kind !== "main" || !ctx.hasUI) return;
		const look = async () => {
			if (looking) return;
			looking = true;
			try {
				for (const content of await takeNotes(ctx.sessionManager.getSessionId()))
					pi.sendMessage({ customType: "huskyline.note", content, display: true, attribution: "agent" }, { deliverAs: "nextTurn" });
			} catch (error) {
				pi.logger.warn("notes failed", { error: String(error) });
			} finally {
				looking = false;
			}
		};
		ctx.setInterval(look, LOOK_EVERY_MS);
		void look();
	});
}
