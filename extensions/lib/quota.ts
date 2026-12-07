// Quota view over OMP's native usage reports: the data behind `/usage`, matched to
// pool accounts. No host imports, so the unit tests run without omp.

/** Structural slice of pi-ai's `UsageLimit`. */
export interface UsageLimitLike {
	id: string;
	label: string;
	scope: { provider: string; accountId?: string; modelId?: string; tier?: string; windowId?: string };
	window?: { id: string; label: string; durationMs?: number; resetsAt?: number };
	amount: { used?: number; limit?: number; usedFraction?: number; remainingFraction?: number; unit: string };
	status?: "ok" | "warning" | "exhausted" | "unknown";
}

/** Structural slice of pi-ai's `UsageReport`. */
export interface UsageReportLike {
	provider: string;
	fetchedAt: number;
	limits: UsageLimitLike[];
	metadata?: Record<string, unknown>;
}

export interface QuotaAccount {
	kind: "oauth" | "api_key";
	credentialId: number;
	email?: string;
	accountId?: string;
	orgId?: string;
}

export type QuotaKind = "ready" | "watch" | "low" | "blocked";

const SEVERITY: Record<QuotaKind, number> = { ready: 0, watch: 1, low: 2, blocked: 3 };

export const QUOTA_GLYPH: Record<QuotaKind | "unknown", string> = {
	ready: "✓",
	watch: "◔",
	low: "!",
	blocked: "✕",
	unknown: "?",
};

/** Fraction of the limit used, with the precedence of pi-ai's `resolveUsedFraction`. */
export function usedFraction(limit: UsageLimitLike): number | undefined {
	const a = limit.amount;
	if (a.usedFraction !== undefined) return a.usedFraction;
	if (a.used !== undefined && a.limit !== undefined && a.limit > 0) return a.used / a.limit;
	if (a.unit === "percent" && a.used !== undefined) return a.used / 100;
	if (a.remainingFraction !== undefined) return Math.max(0, 1 - a.remainingFraction);
	return undefined;
}

/** Percent of the limit left, 0-100. */
export function remainingPercent(limit: UsageLimitLike): number | undefined {
	const used = usedFraction(limit);
	return used === undefined ? undefined : Math.max(0, Math.min(100, (1 - used) * 100));
}

/**
 * Upstream's thresholds on percent left (≤15 low, ≤30 watch). The provider's verdict wins at
 * the edges: "exhausted" is blocked, and "warning" at 0% left (Codex credits still covering
 * requests) is low, not blocked.
 */
export function classifyLimit(limit: UsageLimitLike): QuotaKind | undefined {
	if (limit.status === "exhausted") return "blocked";
	const left = remainingPercent(limit);
	if (left === undefined) return limit.status === "warning" ? "low" : undefined;
	const kind: QuotaKind = left <= 0 ? "blocked" : left <= 15 ? "low" : left <= 30 ? "watch" : "ready";
	if (limit.status !== "warning") return kind;
	return kind === "blocked" ? "low" : kind === "ready" ? "watch" : kind;
}

export interface QuotaSummary {
	kind: QuotaKind | "unknown";
	/** The limit that decides `kind`: the most severe, then the least left. */
	bottleneck?: UsageLimitLike;
	/** Account-wide limits; model-specific rows are left out, as `omp usage` does. */
	limits: UsageLimitLike[];
}

export function summarizeQuota(limits: UsageLimitLike[]): QuotaSummary {
	const accountWide = limits.filter((l) => !l.scope.modelId);
	let kind: QuotaKind | "unknown" = "unknown";
	let bottleneck: UsageLimitLike | undefined;
	for (const limit of accountWide) {
		const k = classifyLimit(limit);
		if (!k) continue;
		const worse =
			kind === "unknown" ||
			SEVERITY[k] > SEVERITY[kind] ||
			(SEVERITY[k] === SEVERITY[kind] && (remainingPercent(limit) ?? 101) < (remainingPercent(bottleneck!) ?? 101));
		if (worse) {
			kind = k;
			bottleneck = limit;
		}
	}
	return { kind, bottleneck, limits: accountWide };
}

function reportCredentialIds(report: UsageReportLike): number[] {
	const meta = report.metadata ?? {};
	if (Array.isArray(meta.credentialIds)) return meta.credentialIds.filter((n): n is number => typeof n === "number");
	return typeof meta.credentialId === "number" ? [meta.credentialId] : [];
}

function metaString(report: UsageReportLike, key: string): string | undefined {
	const value = report.metadata?.[key];
	return typeof value === "string" && value ? value : undefined;
}

/** Same account when every identity field both sides carry agrees and at least one does. */
function sameIdentity(report: UsageReportLike, account: QuotaAccount): boolean {
	const orgId = metaString(report, "orgId");
	if (orgId && account.orgId && orgId !== account.orgId) return false;
	const reportAccountId = metaString(report, "accountId") ?? report.limits.find((l) => l.scope.accountId)?.scope.accountId;
	const pairs: Array<[string | undefined, string | undefined]> = [
		[metaString(report, "email")?.toLowerCase(), account.email?.toLowerCase()],
		[reportAccountId, account.accountId],
	];
	let matched = false;
	for (const [left, right] of pairs) {
		if (!left || !right) continue;
		if (left !== right) return false;
		matched = true;
	}
	return matched;
}

/**
 * The report for one pool account. OMP tags reports with the credential row they came from;
 * OAuth accounts fall back to identity matching for reports without that tag.
 */
export function findAccountReport(reports: UsageReportLike[], account: QuotaAccount): UsageReportLike | undefined {
	const tagged = reports.find((r) => reportCredentialIds(r).includes(account.credentialId));
	if (tagged || account.kind === "api_key") return tagged;
	return reports.find((r) => reportCredentialIds(r).length === 0 && sameIdentity(r, account));
}

/** `5h`, `7d`, `7d opus`, or the provider's label for windows without an id. */
export function windowName(limit: UsageLimitLike): string {
	const base = limit.scope.windowId ?? limit.window?.id ?? limit.label;
	return limit.scope.tier ? `${base} ${limit.scope.tier}` : base;
}

function splitDuration(ms: number): { days: number; hours: number; minutes: number } {
	const totalMinutes = Math.round(ms / 60_000);
	return {
		days: Math.floor(totalMinutes / 1440),
		hours: Math.floor((totalMinutes % 1440) / 60),
		minutes: totalMinutes % 60,
	};
}

/** `~2h`, for the status line. */
export function formatResetShort(resetsAt: number, now: number): string {
	if (resetsAt <= now) return "now";
	const { days, hours, minutes } = splitDuration(resetsAt - now);
	if (days > 0) return `~${days}d`;
	if (hours > 0) return `~${hours}h`;
	return `~${minutes}m`;
}

/** `12m`, `3h`, `2d`: how old a usage report is. */
export function formatAge(ms: number): string {
	const { days, hours, minutes } = splitDuration(ms);
	if (days > 0) return `${days}d`;
	if (hours > 0) return `${hours}h`;
	return `${minutes}m`;
}

/** `in 2h 13m`. */
export function formatResetLong(resetsAt: number, now: number): string {
	if (resetsAt <= now) return "now";
	const { days, hours, minutes } = splitDuration(resetsAt - now);
	if (days > 0) return `in ${days}d ${hours}h`;
	if (hours > 0) return `in ${hours}h ${minutes}m`;
	return `in ${minutes}m`;
}

/** `5h: 58% left, resets in 2h 13m`. */
export function formatLimit(limit: UsageLimitLike, now: number): string {
	const left = remainingPercent(limit);
	const amount = left === undefined ? (limit.status === "exhausted" ? "exhausted" : "no amount reported") : `${Math.round(left)}% left`;
	const resetsAt = limit.window?.resetsAt;
	return `${windowName(limit)}: ${amount}${resetsAt ? `, resets ${formatResetLong(resetsAt, now)}` : ""}`;
}

/** `5h 42% ~2h`: the bottleneck window, for the status line. */
export function formatStatusQuota(summary: QuotaSummary, now: number): string | undefined {
	const limit = summary.bottleneck;
	if (!limit) return undefined;
	const left = remainingPercent(limit);
	const resetsAt = limit.window?.resetsAt;
	return [windowName(limit), left === undefined ? "blocked" : `${Math.round(left)}%`, resetsAt ? formatResetShort(resetsAt, now) : ""]
		.filter(Boolean)
		.join(" ");
}

/** `3 accounts • 2 ready • 1 blocked`. */
export function formatQuotaOverview(kinds: Array<QuotaKind | "unknown">): string {
	const parts = [`${kinds.length} ${kinds.length === 1 ? "account" : "accounts"}`];
	for (const kind of ["ready", "watch", "low", "blocked"] as const) {
		const count = kinds.filter((k) => k === kind).length;
		if (count > 0) parts.push(`${count} ${kind}`);
	}
	const unknown = kinds.filter((k) => k === "unknown").length;
	if (unknown > 0) parts.push(`${unknown} without data`);
	return parts.join(" • ");
}
