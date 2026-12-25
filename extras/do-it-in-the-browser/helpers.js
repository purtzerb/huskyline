// Helpers for eval (JavaScript): filling fields that fight back, and secrets.
// Only newPassword() and keychainGet() return a secret: assign those to a
// variable, never leave them as a cell's last expression.
import { randomInt } from "node:crypto";
import { chmod, mkdir, open } from "node:fs/promises";
import { dirname } from "node:path";

const SETS = ["abcdefghijkmnpqrstuvwxyz", "ABCDEFGHJKLMNPQRSTUVWXYZ", "23456789", "-_"];
const ALL = SETS.join("");

// At least one of each set; only characters that need no escaping in a URL.
export function newPassword(length = 32) {
	for (;;) {
		const p = Array.from({ length }, () => ALL[randomInt(ALL.length)]).join("");
		if (SETS.every((set) => [...p].some((c) => set.includes(c)))) return p;
	}
}

// `security` splits its stdin on spaces and quotes, so names stay plain.
function name(value) {
	if (!/^[\w.@:/-]+$/.test(value)) throw new Error(`bad Keychain name: ${value}`);
	return value;
}

async function security(args, input) {
	const proc = Bun.spawn(["/usr/bin/security", ...args], {
		stdin: input === undefined ? "ignore" : new TextEncoder().encode(input),
		stdout: "pipe",
		stderr: "pipe",
	});
	const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
	return { out, code };
}

// The secret goes over stdin as hex, so it never shows up in the process list.
// Replaces an existing item with the same service and account.
export async function keychainPut(service, account, secret) {
	if (!secret) throw new Error("empty secret, nothing stored");
	const hex = Buffer.from(secret, "utf8").toString("hex");
	const line = `add-generic-password -U -s ${name(service)} -a ${name(account)} -X ${hex}\n`;
	if (line.length > 4000) throw new Error("secret too long for the Keychain helper; use writeSecretFile");
	await security(["-i"], line);
	// `security -i` exits 0 even when a command fails, so read it back.
	if ((await keychainGet(service, account)) !== secret) throw new Error("Keychain item was not stored correctly");
}

export async function keychainGet(service, account) {
	const { out, code } = await security(["find-generic-password", "-s", name(service), "-a", name(account), "-w"]);
	if (code !== 0) throw new Error(`no Keychain item ${service}/${account}`);
	return out.replace(/\n$/, "");
}

export async function keychainDelete(service, account) {
	const { code } = await security(["delete-generic-password", "-s", name(service), "-a", name(account)]);
	if (code !== 0) throw new Error(`could not delete Keychain item ${service}/${account}`);
}

// Creates a mode 600 file. Refuses to overwrite: an older secret may live there.
export async function writeSecretFile(path, content) {
	await mkdir(dirname(path), { recursive: true, mode: 0o700 });
	const file = await open(path, "wx", 0o600);
	try {
		await file.writeFile(content);
	} finally {
		await file.close();
	}
	await chmod(path, 0o600);
}

// Run a step that holds secrets; its error comes out with them removed.
export async function redacted(secrets, step) {
	try {
		return await step();
	} catch (error) {
		let message = String(error?.message ?? error);
		for (const s of secrets) if (s) message = message.split(s).join("[secret]");
		throw new Error(message);
	}
}

// Look at the page. A read is safe to repeat, so a detach or re-render is retried.
export async function look(read, tries = 4) {
	for (let i = 1; ; i++) {
		try {
			return await read();
		} catch (error) {
			if (i >= tries) throw error;
		}
	}
}

// For FIELDS only (fill, select, check), never a button that submits, creates or deletes.
// `act` does the input, `landed` reads the page and returns true when it is there.
// Acts only while the page says it is not there yet. Fetch the tab inside both.
export async function fillStep(label, act, landed, secrets = [], tries = 3) {
	let last = "no error";
	for (let i = 0; i <= tries; i++) {
		if (await look(landed)) return `${label}: on the page`;
		if (i === tries) break;
		try {
			await redacted(secrets, act);
		} catch (error) {
			last = error.message.split("\n")[0].slice(0, 200);
		}
	}
	throw new Error(`${label}: not on the page after ${tries} tries (${last})`);
}

// A key the site shows once. Reveals it, reads it and closes its box inside ONE tab.run:
// omp prints the text of any dialog it finds open between calls, which would print the key.
// `secret` is the element holding it, `reveal` the button that shows it (omit if showing),
// `close` the button that dismisses it. Returns the key: assign it, then keychainPut it.
export async function takeShownSecret(tab, { reveal, secret, close }) {
	return tab.run(
		async ({ page }, o) => {
			if (o.reveal) await page.click(o.reveal);
			const element = await page.waitForSelector(o.secret);
			const value = await element.evaluate((e) => (e.value ?? e.textContent).trim());
			if (o.close) {
				// The key is in hand now; a failed close must not lose it.
				try {
					await page.click(o.close);
					await page.waitForSelector(o.secret, { hidden: true, timeout: 5000 });
				} catch {}
			}
			return value;
		},
		{ args: [{ reveal, secret, close }] },
	);
}
