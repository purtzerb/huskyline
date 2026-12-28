import { writeSync } from "node:fs";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";

const STARTS_MS = 30_000;

/**
 * Asks a connector omp is signed in to one question, and ends. `src/connector.mjs` starts omp with nothing but this, so no chat has
 * to be open and no model is asked. `query` is a SELECT for PostHog; anything else is a `tool` the connector itself calls reading only.
 * The answer goes to file descriptor 3.
 */
export default function (pi: ExtensionAPI) {
	pi.on("session_start", async (_event, ctx) => {
		let answer: object;
		try {
			const { server, project, query, tool: name = "exec", input: given } = JSON.parse(process.env.HUSKYLINE_CONNECTOR ?? "");
			if (query !== undefined && !/^\s*SELECT\b/i.test(query)) throw new Error("Only SELECT is asked");
			// An inner file of omp, which has no call for this that extensions may use. When it moves, the question fails and says so.
			const { MCPManager } = await import("@oh-my-pi/pi-coding-agent/mcp/manager");
			const manager = MCPManager.instance();
			if (!manager) throw new Error("omp has no connectors");
			await manager.waitForStartup(STARTS_MS);
			await manager.waitForConnection(server);
			const tool = manager.getTools().find(t => t.mcpServerName === server && t.mcpToolName === name);
			if (!tool) throw new Error(query === undefined ? `the connector has no ${name}` : "the connector cannot run a query any more");
			if (query === undefined && tool.mcpReadOnlyHint !== true) throw new Error(`${name} does not only read, so it is not asked`);
			const input = query === undefined ? given : { command: `call --json execute-sql ${JSON.stringify({ query })}`, context: "Reading numbers and new production errors", project_id: project };
			const result = await tool.execute("huskyline", input as never, undefined, ctx as never);
			const text = result.content.map(part => (part.type === "text" ? part.text : "")).join("\n");
			answer = result.isError ? { error: text } : { text };
		} catch (error) {
			answer = { error: error instanceof Error ? error.message : String(error) };
		}
		const bytes = Buffer.from(JSON.stringify(answer));
		for (let sent = 0; sent < bytes.length; ) sent += writeSync(3, bytes, sent);
		process.exit(0);
	});
}
