import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { createThings, seatAt, typedOnPage } from "../src/things.mjs";
import { feature } from "../src/util.mjs";

const TYPE = "huskyline.things";
const LOOK_EVERY_MS = 2000;

/**
 * Keeps the owner's chats from telling different things. What they decided stands in one record (src/things.mjs); each chat gets what it
 * needs of it with a message, right after it was shortened, and while it is at work as soon as another chat writes something down.
 * What the owner says about a thing is kept word for word, whether or not anybody writes down what it means.
 */
export default function (pi: ExtensionAPI) {
	if (!feature("things")) return;
	const things = createThings();
	const seatOf = (ctx: ExtensionContext) => (ctx.agent.kind === "main" ? seatAt(ctx.cwd) : null);
	const textOf = (content: unknown) => (typeof content === "string" ? content : Array.isArray(content) ? content.filter(b => b.type === "text").map(b => b.text).join("\n") : "");

	/** What the chat still has before it: all since it was shortened last. */
	const state = (ctx: ExtensionContext) => {
		const entries = ctx.sessionManager.getBranch();
		const at = entries.findLastIndex(e => e.type === "compaction");
		const kept = entries.slice(at + 1);
		const answers = kept.flatMap(e => (e.type === "message" && e.message.role === "assistant" ? [textOf(e.message.content).trim()] : [])).filter(Boolean);
		return {
			chat: ctx.sessionManager.getSessionId(),
			told: kept.filter(e => e.type === "custom_message" && e.customType === TYPE).map(e => JSON.stringify(e)).join("\n"),
			since: at < 0 ? 0 : Date.parse(entries[at].timestamp),
			asked: answers.at(-1) ?? "",
		};
	};
	const message = (content: string) => ({ customType: TYPE, content, display: false, attribution: "agent" as const });
	const guarded = <T>(work: () => T): T | undefined => {
		try {
			return work();
		} catch (error) {
			pi.logger.warn("the record of things failed", { error: String(error) });
			return undefined;
		}
	};

	pi.on("before_agent_start", (event, ctx) => {
		const seat = seatOf(ctx);
		if (!seat) return;
		const content = guarded(() => things.update({ ...seat, ...state(ctx), prompt: event.reason === "revive" ? "" : event.prompt }));
		if (content) return { message: message(content) };
	});

	pi.on("message_end", (event, ctx) => {
		const { role, customType, attribution, parentIrc, steering, content } = event.message as { role: string; customType?: string; attribution?: string; parentIrc?: unknown; steering?: boolean; content: unknown };
		const typed = role === "user" && attribution === "user" && !parentIrc;
		const seat = typed || customType === "huskyline.message" ? seatOf(ctx) : null;
		if (!seat) return;
		// From the Chat page it comes as a message of this program. Its number says so, and its words are taken from where they were kept.
		const mark = typed ? undefined : /<husky-id>([0-9a-f]+)<\/husky-id>/.exec(textOf(content))?.[1];
		const text = typed ? textOf(content) : mark && guarded(() => typedOnPage().find(m => m.id === mark)?.text);
		if (!text) return;
		const now = state(ctx);
		// Said into an answer that is on its way: no turn begins with it, so what it brings up is given here.
		const wanted = steering || mark ? guarded(() => things.update({ ...seat, ...now, prompt: text })) : "";
		guarded(() => things.heard({ ...seat, chat: now.chat, asked: now.asked, text }));
		if (wanted) pi.sendMessage(message(wanted), { deliverAs: "steer" });
	});

	// The summary may have lost it. The chat has it again before it goes on.
	pi.on("session_compact", (_event, ctx) => {
		const seat = seatOf(ctx);
		const content = seat && guarded(() => things.update({ ...seat, ...state(ctx) }));
		if (content) pi.sendMessage(message(content), { deliverAs: ctx.isIdle() ? "nextTurn" : "steer" });
	});

	pi.on("session_start", (_event, ctx) => {
		if (!seatOf(ctx)) return;
		let version = things.version();
		ctx.setInterval(() => {
			const is = things.version();
			if (is === version) return;
			// With nothing on its way the next message brings it.
			if (ctx.isIdle()) return;
			version = is;
			const seat = seatOf(ctx);
			const content = seat && guarded(() => things.update({ ...seat, ...state(ctx) }));
			if (content) pi.sendMessage(message(content), { deliverAs: "steer" });
		}, LOOK_EVERY_MS);
	});
}
