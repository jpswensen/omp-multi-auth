// Runs the unit tests (`*.test.ts`, no omp needed) and, with --host, the host tests
// (`*_check.py`: run omp; need it on PATH, and network except for the vibe one).
//   node tests/run-all.mjs [--host]                 node >= 22.18 runs the TypeScript directly
//   BUN_BE_BUN=1 omp tests/run-all.mjs [--host]     no node: the omp binary doubles as bun
import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const includeHost = process.argv.includes("--host");
const files = readdirSync(dir).sort();
const suites = [
	...files.filter((f) => f.endsWith(".test.ts")).map((f) => ({ name: f, host: false, cmd: process.execPath })),
	...files.filter((f) => f.endsWith("_check.py")).map((f) => ({ name: f, host: true, cmd: "python3" })),
];

// Host tests start `omp`; BUN_BE_BUN would turn it into bun.
const { BUN_BE_BUN: _, ...hostEnv } = process.env;
let passed = 0;
let failed = 0;
let skipped = 0;
for (const suite of suites) {
	if (suite.host && !includeHost) {
		console.log(`⏭  ${suite.name} (skipped: host test, pass --host to run)`);
		skipped++;
		continue;
	}
	console.log(`▶  ${suite.name}`);
	const result = spawnSync(suite.cmd, [join(dir, suite.name)], {
		stdio: "inherit",
		cwd: dir,
		env: suite.host ? hostEnv : process.env,
	});
	if (result.status === 0) {
		passed++;
	} else {
		failed++;
		console.error(`✖  ${suite.name} failed (${result.error?.message ?? `exit code ${result.status}`})\n`);
	}
}

console.log(`\nTest summary: ${passed} passed, ${failed} failed, ${skipped} skipped (${suites.length} total)`);
process.exit(failed > 0 ? 1 : 0);
