// Finds the parent of a subagent session. No host imports, so the unit tests run without omp.
import { closeSync, openSync, readSync } from "node:fs";
import { dirname, resolve } from "node:path";

/** A subagent's transcript lives in its parent's artifact dir: `<parent minus .jsonl>/<name>.jsonl`. */
function isSubagentOf(file: string, parentFile: string): boolean {
	return parentFile.endsWith(".jsonl") && resolve(dirname(file)) === resolve(parentFile.slice(0, -".jsonl".length));
}

/**
 * Session id of the session that spawned this one, or undefined for a top-level session.
 * Forks and `/new` also record a `parentSession`, hence the location check.
 */
export function spawningSessionId(file: string | undefined, parentFile: string | undefined): string | undefined {
	if (!file || !parentFile || !isSubagentOf(file, parentFile)) return undefined;
	try {
		const fd = openSync(parentFile, "r");
		const buffer = Buffer.alloc(16_384);
		let length: number;
		try {
			length = readSync(fd, buffer, 0, buffer.length, 0);
		} finally {
			closeSync(fd);
		}
		// The session header follows the title line; the last piece may be cut off.
		for (const line of buffer.toString("utf8", 0, length).split("\n")) {
			const entry = JSON.parse(line) as { type?: string; id?: unknown };
			if (entry.type === "session") return typeof entry.id === "string" ? entry.id : undefined;
		}
	} catch {
		// unreadable parent: leave the account choice to OMP
	}
	return undefined;
}
