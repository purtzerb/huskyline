import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { listen, stopListening, takeMessages } from "../src/talk.mjs";

const LOOK_EVERY_MS = 3000;

/** Lets any other chat, Claude ones included, leave this omp chat a message through Huskyline. */
export default function (pi: ExtensionAPI) {
	let listening: string | undefined;
	let looking = false;

	pi.on("session_start", async (_event, ctx) => {
		if (ctx.agent.kind !== "main" || !ctx.hasUI) return;
		ctx.setInterval(async () => {
			if (looking) return;
			looking = true;
			try {
				// Starting a new chat or resuming another in the same window changes the id
				const id = ctx.sessionManager.getSessionId();
				if (id !== listening) {
					if (listening) await stopListening(listening);
					await listen(id);
					listening = id;
				}
				for (const content of await takeMessages(id))
					pi.sendMessage(
						{ customType: "huskyline.message", content, display: true, attribution: "agent" },
						{ deliverAs: "aside", triggerTurn: true },
					);
			} finally {
				looking = false;
			}
		}, LOOK_EVERY_MS);
	});

	pi.on("session_shutdown", async () => {
		if (listening) await stopListening(listening);
	});
}
