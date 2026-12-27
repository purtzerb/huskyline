import { watch } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { openLine } from "../src/chat-link.mjs";
import { leadAt } from "../src/lead.mjs";
import { listen, stopListening, takeMessages } from "../src/talk.mjs";
import { DATA_DIR } from "../src/util.mjs";

const LOOK_EVERY_MS = 3000;

/**
 * Lets any other chat, Claude ones included, leave this omp chat a message through Huskyline. In the lead chat it also says what
 * goes on right now and takes what the buttons on the Chat page say: stop, model and how long it thinks.
 */
export default function (pi: ExtensionAPI) {
	let listening: string | undefined;
	let looking: Promise<void> = Promise.resolve();
	let line: Awaited<ReturnType<typeof openLine>> | undefined;
	let folder: ReturnType<typeof watch> | undefined;
	/** The text that is being written, and which turn it is: a button for the one before does nothing to this one. */
	let live: { text: string; thinks: boolean } | null = null;
	let turn = 0;
	let shortens = false;
	/** The tools that run now, by call. */
	const tools = new Map<string, string>();

	const modelOf = (m: { provider: string; id: string; name?: string }) => ({ id: `${m.provider}/${m.id}`, name: m.name ?? m.id });
	const levelsOf = (m?: { thinking?: { efforts?: readonly string[] } }) => ["off", "auto", ...(m?.thinking?.efforts ?? [])];

	const close = async () => {
		folder?.close();
		line?.close();
		folder = line = undefined;
		if (listening) await stopListening(listening);
		listening = undefined;
	};

	const open = async (ctx: ExtensionContext, id: string) => {
		await close();
		await listen(id);
		listening = id;
		if (!leadAt(ctx.cwd)) return;
		line = await openLine(id, {
			state: () => ({
				turn,
				busy: !ctx.isIdle(),
				shortens,
				live,
				model: ctx.model ? modelOf(ctx.model) : null,
				level: pi.getThinkingLevel() ?? "auto",
			}),
			orders: {
				stop: async (given: { turn: number }) => {
					if (given.turn !== turn || ctx.isIdle()) throw new Error("It was done already");
					ctx.abort();
				},
				models: async () => ({
					models: ctx.models.list().filter(m => !m.kind || m.kind === "chat").map(m => ({ ...modelOf(m), by: m.provider })),
					levels: levelsOf(ctx.model),
				}),
				model: async (given: { id: string }) => {
					if (!ctx.isIdle()) throw new Error("Change it when it is done, or stop it first");
					const model = ctx.models.list().find(m => modelOf(m).id === given.id);
					if (!model || !(await pi.setModel(model))) throw new Error("omp cannot use this model now");
					line?.changed();
				},
				level: async (given: { level: string }) => {
					if (!levelsOf(ctx.model).includes(given.level)) throw new Error("This model does not know that");
					pi.setThinkingLevel(given.level as Parameters<typeof pi.setThinkingLevel>[0]);
					line?.changed();
				},
			},
		});
		folder = watch(join(DATA_DIR, "inbox", id), { persistent: false }, () => void look(ctx).catch(() => {}));
		folder.on("error", () => {});
	};

	/** `boundary`: a step just ended, so what the owner wrote is read now. Until then they can take it back. */
	const look = (ctx: ExtensionContext, boundary = false) => {
		// One after the other: two at once would read the same message.
		const done = looking.then(() => takeIn(ctx, boundary));
		looking = done.catch(() => {});
		return done;
	};
	const takeIn = async (ctx: ExtensionContext, boundary: boolean) => {
		// Starting a new chat or resuming another in the same window changes the id
		const id = ctx.sessionManager.getSessionId();
		if (id !== listening) await open(ctx, id);
		// Nothing to wait for: it does nothing, or only waits itself, which a message ends.
		const reads = boundary || !line || ctx.isIdle() || [...tools.values()].includes("wait");
		const messages = await takeMessages(id, undefined, { held: !reads });
		let idle = ctx.isIdle();
		for (const { text: content, quiet } of messages) {
			pi.sendMessage(
				{ customType: "huskyline.message", content, display: !quiet, attribution: "agent" },
				// After a stop, omp adds what comes aside to the talk and answers nothing.
				idle ? { triggerTurn: true } : { deliverAs: "aside", triggerTurn: true },
			);
			// The first one started a turn, and the others go along with it.
			idle = false;
		}
	};

	pi.on("session_start", async (_event, ctx) => {
		if (ctx.agent.kind !== "main" || !ctx.hasUI) return;
		const mine = () => ctx.agent.kind === "main";
		ctx.setInterval(() => look(ctx), LOOK_EVERY_MS);

		pi.on("agent_start", () => {
			if (!mine()) return;
			turn++;
			line?.changed();
		});
		pi.on("agent_end", () => {
			live = null;
			tools.clear();
			// omp counts as idle a moment later.
			ctx.setTimeout(() => {
				line?.changed();
				return look(ctx);
			}, 50);
		});
		pi.on("message_update", event => {
			if (!line || event.message.role !== "assistant") return;
			const parts = event.message.content;
			const text = parts.findLast(p => p.type === "text");
			live = { text: text?.type === "text" ? text.text : "", thinks: parts.at(-1)?.type === "thinking" };
			line.changed();
		});
		pi.on("message_end", () => {
			live = null;
			line?.changed();
		});
		pi.on("tool_execution_start", event => {
			tools.set(event.toolCallId, event.toolName);
			if (event.toolName === "wait") void look(ctx).catch(() => {});
		});
		pi.on("tool_execution_end", event => {
			tools.delete(event.toolCallId);
		});
		pi.on("tool_result", async () => {
			if (line) await look(ctx, true);
		});
		pi.on("auto_compaction_start", () => {
			shortens = true;
			line?.changed();
		});
		pi.on("auto_compaction_end", () => {
			shortens = false;
			line?.changed();
		});
	});

	pi.on("session_shutdown", close);
}
