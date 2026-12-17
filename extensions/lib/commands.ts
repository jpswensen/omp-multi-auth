// /multi-auth command handlers.
import type { ExtensionCommandContext, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { getOAuthProviders } from "@oh-my-pi/pi-ai/oauth";
import {
	accountDetail,
	accountTitle,
	API_KEY_PROVIDERS,
	authStorage,
	FEATURED_PROVIDERS,
	listAccounts,
	providerLabel,
	reloadCredentials,
	sessionId,
	type AccountRow,
	type AuthStorageLike,
} from "./accounts.ts";
import { isRemoteSession, runLogin } from "./login.ts";
import { spawningSessionId } from "./parent.ts";
import {
	findAccountReport,
	formatAge,
	formatLimit,
	formatQuotaOverview,
	formatStatusQuota,
	QUOTA_GLYPH,
	summarizeQuota,
	type QuotaKind,
	type UsageReportLike,
} from "./quota.ts";
import { apiKeyIdentity, identityKey, loadState, maskApiKey, saveState } from "./store.ts";

const BACK = "__back__";
const STATUS_KEY = "multi-auth";

interface Choice {
	value: string;
	label: string;
	description?: string;
}

/** `ctx.ui.select` resolves with the chosen label; keep labels unique and map back. */
async function pick(ctx: ExtensionCommandContext, title: string, choices: Choice[]): Promise<string | undefined> {
	if (choices.length === 0) return undefined;
	const seen = new Map<string, number>();
	const labels = choices.map((c) => {
		const n = (seen.get(c.label) ?? 0) + 1;
		seen.set(c.label, n);
		return n > 1 ? `${c.label} (${n})` : c.label;
	});
	const selected = await ctx.ui.select(
		title,
		choices.map((c, i) => ({ label: labels[i]!, description: c.description })),
	);
	if (selected === undefined) return undefined;
	const index = labels.indexOf(selected);
	return index >= 0 ? choices[index]!.value : undefined;
}

function baseUrlResolver(ctx: ExtensionContext): (provider: string) => string | undefined {
	// The usage cache is keyed by base URL: resolve it the way OMP's own /usage does.
	return (provider) => ctx.modelRegistry.getProviderBaseUrl?.(provider);
}

async function refreshModels(ctx: ExtensionContext, provider: string): Promise<void> {
	try {
		await ctx.modelRegistry.refreshProvider(provider, "online");
	} catch {
		// discovery failures don't undo the credential change
	}
}

// --------------------------------------------------------------------------
// Providers
// --------------------------------------------------------------------------

interface LoginTarget {
	kind: "oauth" | "api_key";
	/** Provider id passed to `authStorage.oauth.login`. */
	loginId: string;
	/** Provider the credential is stored under. */
	provider: string;
}

function otherOAuthProviders(): Array<{ id: string; name: string; storeAs?: string }> {
	const listed = new Set([...FEATURED_PROVIDERS, ...API_KEY_PROVIDERS].map((p) => p.id));
	return getOAuthProviders()
		.filter((p) => p.available && !listed.has(p.id) && !listed.has(p.storeCredentialsAs ?? ""))
		.map((p) => ({ id: p.id, name: p.name, storeAs: p.storeCredentialsAs }))
		.sort((a, b) => a.name.localeCompare(b.name));
}

/** Featured providers, then every provider with a stored credential. */
export function knownProviders(ctx: ExtensionContext): string[] {
	const ids = new Set<string>(FEATURED_PROVIDERS.map((p) => p.id));
	for (const row of authStorage(ctx).credentials.list()) ids.add(row.provider);
	return [...ids];
}

async function chooseLoginTarget(ctx: ExtensionCommandContext, requested?: string): Promise<LoginTarget | undefined> {
	let provider = requested?.trim();
	if (!provider) {
		provider = await pick(ctx, "Add an account for which service?", [
			...FEATURED_PROVIDERS.map((p) => ({
				value: p.id,
				label: p.label,
				description: `${listAccounts(ctx, p.id).length} account(s)`,
			})),
			{ value: "__api_key__", label: "API key…", description: "OpenAI, DeepSeek, OpenRouter, Groq, …" },
			{ value: "__other__", label: "Other OAuth provider…" },
		]);
		if (!provider) return undefined;
		if (provider === "__api_key__") {
			provider = await pick(
				ctx,
				"API key for which provider?",
				API_KEY_PROVIDERS.map((p) => ({
					value: p.id,
					label: p.label,
					description: `${listAccounts(ctx, p.id).filter((r) => r.kind === "api_key").length} key(s)`,
				})),
			);
			if (!provider) return undefined;
			return { kind: "api_key", loginId: provider, provider };
		}
		if (provider === "__other__") {
			const others = otherOAuthProviders();
			provider = await pick(
				ctx,
				"Provider",
				others.map((p) => ({ value: p.id, label: p.name, description: p.id })),
			);
			if (!provider) return undefined;
			const info = others.find((p) => p.id === provider);
			return { kind: "oauth", loginId: provider, provider: info?.storeAs ?? provider };
		}
	}
	if (API_KEY_PROVIDERS.some((p) => p.id === provider)) return { kind: "api_key", loginId: provider, provider };

	if (provider === "openai-codex") {
		const method = await pick(ctx, "How do you want to sign in to ChatGPT?", [
			{
				value: "openai-codex",
				label: "Browser link + paste redirect URL",
				description: isRemoteSession() ? "works over SSH" : "opens your browser",
			},
			{
				value: "openai-codex-device",
				label: "Device code",
				description: "enter a short code at auth.openai.com on any device",
			},
		]);
		if (!method) return undefined;
		return { kind: "oauth", loginId: method, provider: "openai-codex" };
	}
	const info = getOAuthProviders().find((p) => p.id === provider);
	return { kind: "oauth", loginId: provider, provider: info?.storeCredentialsAs ?? provider };
}

// --------------------------------------------------------------------------
// Account selection
// --------------------------------------------------------------------------

function allAccounts(ctx: ExtensionContext): AccountRow[] {
	const state = loadState();
	return knownProviders(ctx).flatMap((p) => listAccounts(ctx, p, state));
}

function rowChoice(row: AccountRow, showProvider: boolean): Choice {
	const detail = accountDetail(row);
	return {
		value: `${row.provider}#${row.credentialId}`,
		label: `${row.active ? "● " : "  "}${accountTitle(row)}`,
		description: [showProvider ? providerLabel(row.provider) : "", detail].filter(Boolean).join(" · ") || undefined,
	};
}

function matchAccounts(rows: AccountRow[], query: string): AccountRow[] {
	const q = query.trim().toLowerCase();
	return rows.filter((r) =>
		[r.label, r.email, r.orgName, r.maskedKey, `${r.provider}#${r.position + 1}`].some((v) => v?.toLowerCase().includes(q)),
	);
}

async function chooseAccount(
	ctx: ExtensionCommandContext,
	title: string,
	opts: { provider?: string; query?: string; oauthOnly?: boolean } = {},
): Promise<AccountRow | undefined> {
	const listed = opts.provider ? listAccounts(ctx, opts.provider) : allAccounts(ctx);
	// Only OAuth accounts can be pinned to a session; OMP picks API keys itself.
	const rows = opts.oauthOnly ? listed.filter((r) => r.kind === "oauth") : listed;
	if (rows.length === 0) {
		ctx.ui.notify(`No ${opts.oauthOnly ? "OAuth accounts" : "accounts"} stored yet. Use /multi-auth add.`, "info");
		return undefined;
	}
	let candidates = rows;
	if (opts.query?.trim()) {
		const hits = matchAccounts(rows, opts.query);
		if (hits.length === 1) return hits[0];
		if (hits.length === 0) {
			ctx.ui.notify(`No account matches "${opts.query}".`, "warning");
			return undefined;
		}
		candidates = hits;
	}
	const providers = new Set(candidates.map((r) => r.provider));
	const value = await pick(ctx, title, candidates.map((r) => rowChoice(r, providers.size > 1)));
	if (!value) return undefined;
	return rows.find((r) => `${r.provider}#${r.credentialId}` === value);
}

/**
 * Storing or deleting a credential clears all of the provider's session pins. Put this
 * session back on the OAuth account it was using, or apply the defaults.
 */
function restoreSessionAccount(ctx: ExtensionContext, provider: string, previous: AccountRow | undefined): void {
	const sid = sessionId(ctx);
	const again =
		previous?.kind === "oauth" ? listAccounts(ctx, provider).find((r) => r.kind === "oauth" && r.key === previous.key) : undefined;
	if (!sid || !again) {
		applyDefaults(ctx);
		return;
	}
	if (!again.active) authStorage(ctx).sessions.pin(provider, sid, again.credentialId);
}

// --------------------------------------------------------------------------
// Actions
// --------------------------------------------------------------------------

/** How `keys.source()` names a credential that OMP uses before stored API keys. */
const SHADOWING_SOURCES: Record<string, string> = {
	runtime: "--api-key key",
	config: "models.yml key",
	oauth: "OAuth login",
};

async function addApiKey(ctx: ExtensionCommandContext, provider: string): Promise<void> {
	const spec = API_KEY_PROVIDERS.find((p) => p.id === provider);
	const entered = await ctx.ui.input(`Paste your ${providerLabel(provider)} API key`, spec?.placeholder, { secret: true });
	const secret = entered?.trim().replace(/^Bearer\s+/i, "");
	if (!secret) {
		ctx.ui.notify("No API key entered.", "info");
		return;
	}
	const storage = authStorage(ctx);
	const key = apiKeyIdentity(provider, secret);
	const rowsBefore = listAccounts(ctx, provider);
	const existed = rowsBefore.some((r) => r.key === key);
	// source "login" puts the key ahead of the provider's environment variable.
	await storage.credentials.upsert(provider, { type: "api_key", key: secret, source: "login" });
	restoreSessionAccount(ctx, provider, rowsBefore.find((r) => r.active));
	await refreshModels(ctx, provider);

	const state = loadState();
	const existingLabel = state.labels[key];
	const label = await ctx.ui.input(
		existed ? `Key already stored. Label (Enter keeps "${existingLabel ?? ""}")` : "Label this key (optional)",
		existingLabel ?? "e.g. work, personal",
	);
	if (label?.trim()) {
		state.labels[key] = label.trim();
		saveState(state);
	}
	const name = label?.trim() || existingLabel || `API key ${maskApiKey(secret)}`;
	const shadow = SHADOWING_SOURCES[storage.keys.source(provider)?.kind ?? ""];
	const count = listAccounts(ctx, provider).filter((r) => r.kind === "api_key").length;
	ctx.ui.notify(
		`${existed ? "Updated" : "Added"} ${name} for ${providerLabel(provider)} (${count} key(s)).` +
			(shadow ? ` OMP uses your ${shadow} for ${provider} before stored API keys.` : ""),
		shadow ? "warning" : "info",
	);
}

export async function handleAdd(ctx: ExtensionCommandContext, requested?: string): Promise<void> {
	const target = await chooseLoginTarget(ctx, requested);
	if (!target) return;
	await reloadCredentials(ctx);
	if (target.kind === "api_key") return addApiKey(ctx, target.provider);

	const rowsBefore = listAccounts(ctx, target.provider);
	const before = new Set(rowsBefore.map((r) => r.key));
	const outcome = await runLogin(ctx, target.loginId);
	if (outcome.status === "cancelled") {
		ctx.ui.notify("Login cancelled.", "info");
		return;
	}
	if (outcome.status === "error") {
		ctx.ui.notify(`Login failed: ${outcome.message}`, "error");
		return;
	}

	restoreSessionAccount(ctx, target.provider, rowsBefore.find((r) => r.active));
	await refreshModels(ctx, target.provider);

	const identity = outcome.identity;
	if (!identity || identity.type !== "oauth") {
		ctx.ui.notify(`Saved credentials for ${target.provider}.`, "info");
		return;
	}
	const key = identityKey(target.provider, identity);
	const who = identity.email ?? identity.accountId ?? "account";
	const replaced = key !== undefined && before.has(key);
	const state = loadState();
	const existingLabel = key ? state.labels[key] : undefined;

	const label = await ctx.ui.input(
		replaced ? `Re-authenticated ${who}. Label (Enter keeps "${existingLabel ?? ""}")` : `Logged in as ${who}. Label this account (optional)`,
		existingLabel ?? "e.g. work, personal",
	);
	if (key && label?.trim()) {
		state.labels[key] = label.trim();
		saveState(state);
	}
	const count = listAccounts(ctx, target.provider).filter((r) => r.kind === "oauth").length;
	ctx.ui.notify(
		`${replaced ? "Refreshed" : "Added"} ${label?.trim() || existingLabel || who} for ${providerLabel(target.provider)} (${count} account(s) total).`,
		"info",
	);
}

export async function handleSwitch(ctx: ExtensionCommandContext, query?: string): Promise<void> {
	await reloadCredentials(ctx);
	const oauthRows = (provider: string) => listAccounts(ctx, provider).filter((r) => r.kind === "oauth");
	const provider = ctx.model?.provider;
	const scoped = provider && oauthRows(provider).length > 0 ? provider : undefined;
	// A query searches the current model's provider first, then everything.
	const scopedHit = query && scoped ? matchAccounts(oauthRows(scoped), query) : [];
	const row =
		scopedHit.length === 1
			? scopedHit[0]
			: await chooseAccount(ctx, "Use which account in this session?", {
					provider: query && scopedHit.length === 0 ? undefined : scoped,
					query,
					oauthOnly: true,
				});
	if (!row) return;
	const sid = sessionId(ctx);
	if (!sid) {
		ctx.ui.notify("No active session to pin an account to.", "error");
		return;
	}
	const ok = authStorage(ctx).sessions.pin(row.provider, sid, row.credentialId);
	if (!ok) {
		ctx.ui.notify(`Could not switch to ${accountTitle(row)}.`, "error");
		return;
	}
	const modelHint =
		ctx.model?.provider === row.provider ? "" : ` Pick a ${providerLabel(row.provider)} model with /model to use it.`;
	ctx.ui.notify(`This session now uses ${accountTitle(row)}.${modelHint}`, "info");
	updateStatus(ctx);
}

export async function handleDefault(ctx: ExtensionCommandContext, query?: string): Promise<void> {
	await reloadCredentials(ctx);
	const row = await chooseAccount(ctx, "Default account for new sessions", { query, oauthOnly: true });
	if (!row?.key) return;
	const state = loadState();
	if (state.defaults[row.provider] === row.key) {
		delete state.defaults[row.provider];
		saveState(state);
		ctx.ui.notify(`Cleared default for ${providerLabel(row.provider)} (OMP picks by remaining quota).`, "info");
		return;
	}
	state.defaults[row.provider] = row.key;
	saveState(state);
	ctx.ui.notify(`New sessions will start on ${accountTitle(row)} for ${providerLabel(row.provider)}.`, "info");
}

export async function handleRename(ctx: ExtensionCommandContext, query?: string): Promise<void> {
	await reloadCredentials(ctx);
	const row = await chooseAccount(ctx, "Rename which account?", { query });
	if (!row?.key) return;
	const who = row.kind === "api_key" ? `API key ${row.maskedKey}` : (row.email ?? row.accountId);
	const label = await ctx.ui.input(`Label for ${who} (empty clears)`, row.label ?? "");
	if (label === undefined) return;
	const state = loadState();
	if (label.trim()) state.labels[row.key] = label.trim();
	else delete state.labels[row.key];
	saveState(state);
	ctx.ui.notify(label.trim() ? `Renamed to ${label.trim()}.` : "Label cleared.", "info");
	updateStatus(ctx);
}

export async function handleRemove(ctx: ExtensionCommandContext, query?: string): Promise<void> {
	await reloadCredentials(ctx);
	const row = await chooseAccount(ctx, "Remove which account?", { query });
	if (!row) return;
	const verb = row.kind === "api_key" ? "Delete" : "Log out and delete";
	const ok = await ctx.ui.confirm("Remove account", `${verb} ${accountTitle(row)} from ${providerLabel(row.provider)}?`);
	if (!ok) return;
	const serving = listAccounts(ctx, row.provider).find((r) => r.active && r.credentialId !== row.credentialId);
	const removed = await authStorage(ctx).credentials.removeById(row.provider, row.credentialId);
	if (!removed) {
		ctx.ui.notify("That credential was already gone.", "warning");
		return;
	}
	if (row.key) {
		const state = loadState();
		delete state.labels[row.key];
		if (state.defaults[row.provider] === row.key) delete state.defaults[row.provider];
		saveState(state);
	}
	restoreSessionAccount(ctx, row.provider, serving);
	await refreshModels(ctx, row.provider);
	ctx.ui.notify(`Removed ${accountTitle(row)}.`, "info");
	updateStatus(ctx);
}

export async function handleList(ctx: ExtensionCommandContext): Promise<void> {
	await reloadCredentials(ctx);
	const rows = allAccounts(ctx);
	if (rows.length === 0) {
		ctx.ui.notify("No accounts stored yet. Use /multi-auth add.", "info");
		return;
	}
	const lines: string[] = [];
	for (const provider of [...new Set(rows.map((r) => r.provider))]) {
		lines.push(`${providerLabel(provider)}:`);
		for (const r of rows.filter((x) => x.provider === provider)) {
			const detail = accountDetail(r);
			lines.push(`  ${r.active ? "●" : "○"} ${accountTitle(r)}${detail ? `  — ${detail}` : ""}`);
		}
	}
	lines.push("", "● = serving this session. OMP fails over to other accounts and keys on rate limits.");
	ctx.ui.notify(lines.join("\n"), "info");
}

function noUsageReason(storage: AuthStorageLike, row: AccountRow): string {
	const rejected = storage.usage.authRejection?.(row.provider, row.credentialId);
	if (rejected) return `usage check rejected the sign-in (HTTP ${rejected}); run /multi-auth add to log in again`;
	return storage.usage.providerFor(row.provider) ? "no usage data yet" : "provider reports no usage";
}

/** `/multi-auth limits [--refresh]`: quota windows of every account, from OMP's usage reports. */
export async function handleLimits(ctx: ExtensionCommandContext, args?: string): Promise<void> {
	await reloadCredentials(ctx);
	const rows = allAccounts(ctx);
	if (rows.length === 0) {
		ctx.ui.notify("No accounts stored yet. Use /multi-auth add.", "info");
		return;
	}
	const storage = authStorage(ctx);
	const refresh = /(^|\s)--?refresh(\s|$)/.test(args ?? "");
	const providers = [...new Set(rows.map((r) => r.provider))];
	ctx.ui.notify(`Checking limits across ${rows.length} account(s)…`, "info");

	const signal = AbortSignal.timeout(30_000);
	const reports = new Map<string, UsageReportLike[] | Error>();
	await Promise.all(
		providers.map(async (provider) => {
			try {
				if (refresh && storage.usage.providerFor(provider)) await storage.usage.invalidate(provider, signal);
				reports.set(provider, (await storage.usage.reports({ provider, baseUrlResolver: baseUrlResolver(ctx), signal })) ?? []);
			} catch (error) {
				reports.set(provider, error instanceof Error ? error : new Error(String(error)));
			}
		}),
	);

	const now = Date.now();
	const kinds: Array<QuotaKind | "unknown"> = [];
	const lines: string[] = [];
	for (const provider of providers) {
		lines.push(`${providerLabel(provider)}:`);
		const fetched = reports.get(provider);
		for (const row of rows.filter((r) => r.provider === provider)) {
			const head = `${row.active ? "●" : "○"} ${accountTitle(row)}`;
			if (fetched instanceof Error) {
				kinds.push("unknown");
				lines.push(`  ${QUOTA_GLYPH.unknown} ${head} — usage check failed: ${fetched.message}`);
				continue;
			}
			const report = findAccountReport(fetched ?? [], row);
			if (!report) {
				kinds.push("unknown");
				lines.push(`  ${QUOTA_GLYPH.unknown} ${head} — ${noUsageReason(storage, row)}`);
				continue;
			}
			const summary = summarizeQuota(report.limits);
			kinds.push(summary.kind);
			const age = now - report.fetchedAt > 15 * 60_000 ? ` (data from ${formatAge(now - report.fetchedAt)} ago)` : "";
			const verdict = summary.kind === "unknown" ? "no account-wide limits reported" : summary.kind;
			lines.push(`  ${QUOTA_GLYPH[summary.kind]} ${head} — ${verdict}${age}`);
			for (const limit of summary.limits) lines.push(`      ${formatLimit(limit, now)}`);
		}
	}
	lines.push(
		"",
		formatQuotaOverview(kinds),
		`● = serving this session. ${refresh ? "Freshly checked." : "From OMP's usage cache; add --refresh to re-check now."}`,
	);
	ctx.ui.notify(lines.join("\n"), "info");
}

export async function handleMenu(ctx: ExtensionCommandContext): Promise<void> {
	while (true) {
		const action = await pick(ctx, "Multi-account manager", [
			{ value: "add", label: "Add / re-login account", description: "OAuth (works over SSH) or API key" },
			{ value: "switch", label: "Switch account for this session" },
			{ value: "list", label: "List accounts" },
			{ value: "limits", label: "Show quota / usage limits" },
			{ value: "default", label: "Set default account for new sessions" },
			{ value: "rename", label: "Rename (label) an account" },
			{ value: "remove", label: "Remove an account" },
			{ value: BACK, label: "Close" },
		]);
		if (!action || action === BACK) return;
		// Run one action, then leave the menu so its result stays visible.
		switch (action) {
			case "add":
				return handleAdd(ctx);
			case "switch":
				return handleSwitch(ctx);
			case "list":
				return handleList(ctx);
			case "limits":
				return handleLimits(ctx);
			case "default":
				return handleDefault(ctx);
			case "rename":
				return handleRename(ctx);
			case "remove":
				return handleRemove(ctx);
		}
	}
}

// --------------------------------------------------------------------------
// Session hooks
// --------------------------------------------------------------------------

/** Last quota text per `provider#credentialId`, shown while a fresh read is in flight. */
const statusQuota = new Map<string, string | undefined>();
let statusGeneration = 0;

/** Status line: which account serves the current model's provider, and its tightest quota window. */
export function updateStatus(ctx: ExtensionContext): void {
	if (!ctx.hasUI) return;
	const generation = ++statusGeneration;
	const provider = ctx.model?.provider;
	const rows = provider ? listAccounts(ctx, provider) : [];
	if (!provider || rows.length === 0) {
		ctx.ui.setStatus(STATUS_KEY, undefined);
		return;
	}
	const active = rows.find((r) => r.active);
	const acct =
		rows.length < 2
			? undefined
			: active
				? `acct: ${active.label ?? active.email ?? active.accountId ?? active.maskedKey}`
				: `acct: auto (${rows.length})`;
	const target = active ?? (rows.length === 1 ? rows[0] : undefined);
	const cacheKey = target ? `${provider}#${target.credentialId}` : undefined;
	const show = (quota: string | undefined) => {
		if (generation !== statusGeneration) return; // a newer update owns the status line
		ctx.ui.setStatus(STATUS_KEY, [acct, quota].filter(Boolean).join(" · ") || undefined);
	};
	show(cacheKey ? statusQuota.get(cacheKey) : undefined);
	if (!target || !cacheKey) return;
	// Within OMP's usage TTL this is a cache read; OMP's own status line polls the same way.
	authStorage(ctx)
		.usage.reports({ provider, baseUrlResolver: baseUrlResolver(ctx), signal: AbortSignal.timeout(2_000) })
		.then(
			(reports) => {
				const report = findAccountReport(reports ?? [], target);
				const text = report ? formatStatusQuota(summarizeQuota(report.limits), Date.now()) : undefined;
				statusQuota.set(cacheKey, text);
				show(text);
			},
			() => {
				// Slow or failed read: keep the last known quota; the next refresh retries.
			},
		);
}

/**
 * Put a subagent on the accounts its parent is using. OMP does this for `task` subagents but
 * not for vibe workers (19.7.0), which would otherwise each pick an account of their own.
 * Runs before every turn so that a later `/multi-auth switch` in the parent reaches them too.
 */
export function followParent(ctx: ExtensionContext): void {
	const sid = sessionId(ctx);
	const parent = spawningSessionId(ctx.sessionManager.getSessionFile(), ctx.sessionManager.getHeader()?.parentSession);
	if (sid && parent) authStorage(ctx).sessions.inherit(parent, sid);
}

/** Pin each provider's default account onto a session that hasn't picked one yet. */
export function applyDefaults(ctx: ExtensionContext): void {
	const sid = sessionId(ctx);
	if (!sid) return;
	const state = loadState();
	for (const [provider, key] of Object.entries(state.defaults)) {
		const rows = listAccounts(ctx, provider, state).filter((r) => r.kind === "oauth");
		if (rows.some((r) => r.active)) continue;
		const target = rows.find((r) => r.key === key);
		if (target) authStorage(ctx).sessions.pin(provider, sid, target.credentialId);
	}
}
