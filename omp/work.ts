import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { isMain, leadAt } from "../src/lead.mjs";
import { writesMainLead } from "../src/leads.mjs";
import { BASE_URL, ROOT } from "../src/util.mjs";
import { holdOf, SENT } from "../src/work-orders.mjs";

const TYPE = "huskyline.work";
const POLL_MS = 5000;
const NUDGE_MS = 30_000;
/** omp may go on with cut off agents by itself; what still stands after this did not. */
const SETTLE_MS = 15_000;

type Due = { id: string; to: string; text: string; what: string };

/**
 * The lead chat's side of the work list. After a restart or a compaction the lead gets the list; a new agent whose plan is
 * used up waits on it; and a word that waited for something goes to its agent by itself once that is over.
 */
export default function (pi: ExtensionAPI) {
	const leadOf = (ctx: ExtensionContext) => (ctx.agent.kind === "main" ? leadAt(ctx.cwd) : undefined);
	const isLead = (ctx: ExtensionContext) => Boolean(leadOf(ctx));

	const ask = async (method: string, body: object, ms = 20_000) => {
		const res = await fetch(`${BASE_URL}/api/${method}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
			signal: AbortSignal.timeout(ms),
		});
		const value = await res.json();
		if (!res.ok) throw new Error(value.error);
		return value;
	};

	const page = async (ctx: ExtensionContext, started?: number) => {
		const body = { from: ctx.sessionManager.getSessionId(), started, most: 12 };
		return ask("workPage", body, 60_000).catch(async () => {
			await pi.exec("node", [`${ROOT}/src/cli.mjs`, "up"], { timeout: 30_000 });
			return ask("workPage", body, 60_000);
		});
	};

	/** The way `write agent://…` takes, as omp has no call for it that extensions may use. When it changes, the lead is asked to send. */
	const send = async (ctx: ExtensionContext, { to, text }: Due) => {
		// Not at the top: this is an inner file of omp, and once it moves, a static import would stop the whole extension.
		const { AgentProtocolHandler } = await import("@oh-my-pi/pi-coding-agent/internal-urls/agent-protocol");
		const session = {
			agentRegistry: pi.pi.AgentRegistry.global(),
			getAgentId: () => ctx.agent.id,
			getSessionFile: () => ctx.sessionManager.getSessionFile(),
			settings: pi.pi.settings,
			enableIrc: true,
			taskDepth: 0,
		};
		const url = Object.assign(new URL(`agent://${to}`), { rawHost: to });
		const result = await new AgentProtocolHandler().write(url as never, text, { session } as never);
		if (!result || result.isError) throw new Error(result?.content?.[0]?.text ?? "omp gave no answer");
	};

	let polling = false;
	const sendDue = async (ctx: ExtensionContext) => {
		if (polling) return;
		polling = true;
		const from = ctx.sessionManager.getSessionId();
		try {
			for (const due of (await ask("workDue", { from })) as Due[]) {
				try {
					await send(ctx, due);
				} catch (error) {
					await ask("workSent", { from, id: due.id, ok: false, why: String(error) });
					continue;
				}
				// The record comes first: from it the list knows that this went out, whatever happens next.
				pi.appendEntry(SENT, due);
				await ask("workSent", { from, id: due.id, ok: true });
				pi.sendMessage({ customType: TYPE, content: `Huskyline sent this on to ${due.to} by itself, as what it waited for is over: ${due.text}`, display: true, attribution: "agent" }, { deliverAs: "nextTurn" });
			}
		} catch {
			// The server is not up. It keeps what waits, and the next round asks again.
		} finally {
			polling = false;
		}
	};

	/** An agent that stands still gets one sentence from here, and the lead is not woken for it. */
	let nudging = false;
	const nudge = async (ctx: ExtensionContext) => {
		if (nudging) return;
		nudging = true;
		const from = ctx.sessionManager.getSessionId();
		try {
			for (const due of (await ask("nudgeDue", { from })) as Due[]) {
				const ok = await send(ctx, due).then(() => true, () => false);
				await ask("nudgeSent", { from, id: due.id, ok });
			}
		} catch {
			// The server is not up. Without a word from here it wakes the lead as before.
		} finally {
			nudging = false;
		}
	};

	pi.on("session_start", (_event, ctx) => {
		if (!isLead(ctx) || !ctx.hasUI) return;
		// Loaded into a chat whose agents are at work: nothing was cut off.
		const started = ctx.getAsyncJobSnapshot()?.running.length ? undefined : Date.now();
		ctx.setTimeout(async () => {
			try {
				const { text, broke } = await page(ctx, started);
				if (!started || text.includes("Nothing is open.")) return;
				const first = broke ? "This chat was opened again. Take up what broke off, the most important first; ask nothing you can see here.\n\n" : "";
				pi.sendMessage({ customType: TYPE, content: first + text, display: true, attribution: "agent" }, broke ? { deliverAs: "aside", triggerTurn: true } : { deliverAs: "nextTurn" });
			} catch (error) {
				pi.logger.warn("work list failed", { error: String(error) });
			}
		}, SETTLE_MS);
		ctx.setInterval(() => sendDue(ctx), POLL_MS);
		ctx.setInterval(() => nudge(ctx), NUDGE_MS);
	});

	// Beside a turn that begins anyway, so that a wish nobody wrote down costs no turn of its own.
	pi.on("before_agent_start", async (_event, ctx) => {
		if (!isLead(ctx)) return;
		const { text } = await ask("requestsForgotten", { from: ctx.sessionManager.getSessionId() }, 2000).catch(() => ({ text: "" }));
		if (text) return { message: { customType: TYPE, content: text, display: false, attribution: "agent" } };
	});

	pi.on("session_compact", async (_event, ctx) => {
		if (!isLead(ctx)) return;
		try {
			pi.sendMessage({ customType: TYPE, content: (await page(ctx)).text, display: true, attribution: "agent" });
		} catch (error) {
			pi.logger.warn("work list failed", { error: String(error) });
		}
	});

	pi.on("tool_call", async (event, ctx) => {
		const lead = leadOf(ctx);
		if (!lead) return;
		if (!isMain(lead) && ["write", "edit"].includes(event.toolName) && writesMainLead({ cwd: ctx.cwd, input: event.input }))
			return { block: true, reason: "The main lead's rules and map are its own to change. Tell it what belongs there; your own additions go through `huskyline leadSet`." };
		if (event.toolName !== "task") return;
		type Task = { model?: string; task?: string; assignment?: string; prompt?: string };
		const input = event.input as Task & { context?: string; tasks?: Task[] };
		const tasks = input.tasks ?? [input];
		// A list that cannot be asked must never stop all work.
		const may = await ask("workMay", { from: ctx.sessionManager.getSessionId(), models: tasks.map(t => t.model ?? ""), context: input.context ?? "", texts: tasks.map(t => t.task ?? t.assignment ?? t.prompt ?? "") }, 20_000).catch(() => null);
		if (may?.wait) return { block: true, reason: may.wait };
		// Which model the plans and the past jobs speak for. The lead overrules it with a reason in the order.
		const call = event.input as { i?: string; context?: string; model?: string; task?: string; name?: string; tasks?: { model?: string; task?: string; name?: string }[] };
		const orders = (call.tasks ?? [call]).map(t => ({ title: t.name || call.i || "", text: `${t.task ?? ""}\n${call.context ?? ""}`, model: t.model ?? call.model ?? "" }));
		const told = await ask("advise", { orders }, 40_000).catch(() => null);
		if (told?.advice) return { block: true, reason: told.advice };
	});

	pi.on("tool_result", (event, ctx) => {
		if (event.toolName !== "write" || event.isError || !isLead(ctx)) return;
		const { path, content } = event.input as { path?: string; content?: string };
		const to = /^agent:\/\/([\w.-]+)$/.exec(path ?? "")?.[1];
		if (!to || typeof content !== "string" || !holdOf(content)) return;
		return {
			additionalContext: `You need not remember that "go on". Leave it with the work list, and it goes to ${to} by itself once the way is free: \`huskyline workAdd '{"to":"${to}","what":"…","project":"…","text":"Go on with …","for":["release"]}'\` ("for" also takes a w-…, a need-…, or a plan).`,
		};
	});
}
