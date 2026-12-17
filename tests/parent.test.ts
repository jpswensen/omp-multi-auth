import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawningSessionId } from "../extensions/lib/parent.ts";

const dir = mkdtempSync(join(tmpdir(), "omp-multi-auth-parent-"));
try {
	const parent = join(dir, "2026_abc.jsonl");
	// OMP writes a title line ahead of the session header.
	writeFileSync(parent, `{"type":"title","title":""}\n{"type":"session","id":"parent-id"}\n`);
	mkdirSync(join(dir, "2026_abc"));

	assert.equal(spawningSessionId(join(dir, "2026_abc", "worker.jsonl"), parent), "parent-id");
	// A fork or /new records parentSession too, but sits next to it: its own choice stands.
	assert.equal(spawningSessionId(join(dir, "2026_def.jsonl"), parent), undefined);
	assert.equal(spawningSessionId(join(dir, "2026_abc", "worker.jsonl"), undefined), undefined);
	assert.equal(spawningSessionId(undefined, parent), undefined);
	assert.equal(spawningSessionId(join(dir, "gone", "worker.jsonl"), join(dir, "gone.jsonl")), undefined);
} finally {
	rmSync(dir, { recursive: true, force: true });
}
console.log("parent: ok");
