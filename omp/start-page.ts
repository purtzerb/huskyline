import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { leadAt } from "../src/lead.mjs";
import { createStartPage } from "../src/start-page.mjs";
import { createLessons } from "../src/lessons.mjs";
import { feature } from "../src/util.mjs";

const TYPE = "huskyline.start";

/**
 * Every chat and agent gets its project's start page with its first prompt, and later what was decided since. The main lead
 * also gets the owner's memory, where that is on: the short lines always, and the page of whoever is named. A lead for some projects gets only
 * when they are available. Whoever gets an order about one of the owner's goals hears what was done for it already.
 */
export default function (pi: ExtensionAPI) {
	const pages = createStartPage();
	const memory = feature("memory") ? import("../src/lead-memory.mjs").then(m => m.createLeadMemory()) : null;
	memory?.catch(() => {});
	const remembered = async (lead: ReturnType<typeof leadAt>, told: string, prompt: string) => {
		if (!memory) return "";
		const { update, forAgent } = await memory;
		return lead ? update({ told, prompt, lead }) : prompt ? forAgent({ told, prompt }) : "";
	};
	const lessons = createLessons();
	const leadOf = (ctx: ExtensionContext) => (ctx.agent.kind === "main" ? leadAt(ctx.cwd) : undefined);

	/** What the chat has to be given now. One part that fails never takes the other with it. */
	const parts = async (ctx: ExtensionContext, prompt: string) => {
		const entries = ctx.sessionManager.getBranch();
		// What was told before a compaction is no longer in front of the chat.
		const since = entries.slice(entries.findLastIndex(e => e.type === "compaction") + 1);
		const told = since.filter(e => e.type === "custom_message" && e.customType === TYPE).map(e => JSON.stringify(e)).join("\n");
		const lead = leadOf(ctx);
		const tried = await Promise.allSettled([
			// Agents do not get the lead's instructions, so they need the rules from the page.
			pages.update({ cwd: ctx.cwd, told, isLead: Boolean(lead) }),
			remembered(lead, told, prompt),
			// What went wrong once, for every lead and whoever does the same kind of work.
			lead || prompt ? lessons.update({ told, lead: Boolean(lead), projects: lead?.projects ?? null, prompt }) : "",
		]);
		for (const t of tried) if (t.status === "rejected") pi.logger.warn("start page failed", { error: String(t.reason) });
		return tried.flatMap(t => (t.status === "fulfilled" && t.value ? [t.value] : [])).join("\n\n");
	};

	pi.on("before_agent_start", async (event, ctx) => {
		const content = await parts(ctx, event.reason === "revive" ? "" : event.prompt);
		if (content) return { message: { customType: TYPE, content, display: true, attribution: "agent" } };
	});

	// The lead works on for hours without a word from the owner, so it does not wait for the next one.
	pi.on("session_compact", async (_event, ctx) => {
		if (!leadOf(ctx)) return;
		const content = await parts(ctx, "");
		if (content) pi.sendMessage({ customType: TYPE, content, display: true, attribution: "agent" });
	});
}
