import assert from "node:assert/strict";
import {
	classifyLimit,
	findAccountReport,
	formatLimit,
	formatQuotaOverview,
	formatStatusQuota,
	summarizeQuota,
	type UsageLimitLike,
	type UsageReportLike,
} from "../extensions/lib/quota.ts";

const NOW = Date.UTC(2026, 0, 1, 12, 0, 0);
const HOUR = 3_600_000;

function limit(windowId: string, usedPercent: number, extra: Partial<UsageLimitLike> = {}): UsageLimitLike {
	return {
		id: `p:${windowId}`,
		label: windowId,
		scope: { provider: "p", windowId, ...extra.scope },
		window: { id: windowId, label: windowId, resetsAt: NOW + 2 * HOUR + 10 * 60_000 },
		amount: { used: usedPercent, unit: "percent" },
		...extra,
	};
}

function report(limits: UsageLimitLike[], metadata: Record<string, unknown>): UsageReportLike {
	return { provider: "p", fetchedAt: NOW, limits, metadata };
}

// Thresholds on percent left.
assert.equal(classifyLimit(limit("5h", 50)), "ready");
assert.equal(classifyLimit(limit("5h", 80)), "watch");
assert.equal(classifyLimit(limit("5h", 90)), "low");
assert.equal(classifyLimit(limit("5h", 100)), "blocked");

// Codex reports a fully used window that credits still cover as "warning": not blocked.
assert.equal(classifyLimit(limit("5h", 100, { status: "warning" })), "low");
// The provider's "exhausted" verdict wins even when the amount looks fine (retry-after blocks).
assert.equal(classifyLimit(limit("retry-after", 10, { status: "exhausted" })), "blocked");

// Amounts in tokens use used/limit.
assert.equal(classifyLimit({ ...limit("1d", 0), amount: { used: 950, limit: 1000, unit: "tokens" } }), "low");

// The bottleneck is the most severe window; a model-specific window never blocks the account.
const summary = summarizeQuota([
	limit("5h", 58),
	limit("7d", 88),
	limit("7d", 100, { scope: { provider: "p", windowId: "7d", modelId: "opus" } }),
]);
assert.equal(summary.kind, "low");
assert.equal(summary.bottleneck?.scope.windowId, "7d");
assert.equal(summary.limits.length, 2);
assert.equal(summarizeQuota([]).kind, "unknown");

// Status line shows the bottleneck: window, percent left, time to reset.
assert.equal(formatStatusQuota(summarizeQuota([limit("5h", 58), limit("7d", 20)]), NOW), "5h 42% ~2h");
assert.equal(formatLimit(limit("7d", 20, { window: { id: "7d", label: "7d", resetsAt: NOW + 76 * HOUR } }), NOW), "7d: 80% left, resets in 3d 4h");
assert.equal(formatQuotaOverview(["ready", "ready", "blocked", "unknown"]), "4 accounts • 2 ready • 1 blocked • 1 without data");

// Reports are matched to accounts by the credential row OMP tagged them with.
const tagged = report([limit("5h", 10)], { credentialId: 7 });
const merged = report([limit("5h", 20)], { credentialIds: [3, 4] });
const untagged = report([limit("5h", 30)], { email: "Me@Example.com", orgId: "org-1" });
const reports = [tagged, merged, untagged];
assert.equal(findAccountReport(reports, { kind: "oauth", credentialId: 7 }), tagged);
assert.equal(findAccountReport(reports, { kind: "oauth", credentialId: 4 }), merged);
// Untagged reports fall back to identity for OAuth accounts only.
assert.equal(findAccountReport(reports, { kind: "oauth", credentialId: 9, email: "me@example.com", orgId: "org-1" }), untagged);
assert.equal(findAccountReport(reports, { kind: "oauth", credentialId: 9, email: "me@example.com", orgId: "org-2" }), undefined);
assert.equal(findAccountReport(reports, { kind: "api_key", credentialId: 9 }), undefined);
// A report tagged for another credential is never borrowed through identity.
assert.equal(
	findAccountReport([report([limit("5h", 10)], { credentialId: 1, email: "me@example.com" })], {
		kind: "oauth",
		credentialId: 2,
		email: "me@example.com",
	}),
	undefined,
);

console.log("quota: ok");
