// /multi-auth command handlers.
import type { ExtensionCommandContext, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { getOAuthProviders } from "@oh-my-pi/pi-ai/oauth";
import {
	accountDetail,
	accountTitle,
	authStorage,
	FEATURED_PROVIDERS,
	listAccounts,
	providerLabel,
	sessionId,
	type AccountRow,
} from "./accounts.ts";
import { isRemoteSession, runLogin } from "./login.ts";
import { identityKey, loadState, saveState } from "./store.ts";

const BACK = "__back__";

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

// --------------------------------------------------------------------------
// Providers
// --------------------------------------------------------------------------

interface LoginTarget {
	/** Provider id passed to `authStorage.oauth.login`. */
	loginId: string;
	/** Provider the credential is stored under. */
	provider: string;
}

function otherOAuthProviders(): Array<{ id: string; name: string; storeAs?: string }> {
	const featured = new Set(FEATURED_PROVIDERS.map((p) => p.id));
	return getOAuthProviders()
		.filter((p) => p.available && !featured.has(p.id) && !featured.has(p.storeCredentialsAs ?? ""))
		.map((p) => ({ id: p.id, name: p.name, storeAs: p.storeCredentialsAs }))
		.sort((a, b) => a.name.localeCompare(b.name));
}

export function knownProviders(ctx: ExtensionContext): string[] {
	const ids = new Set<string>(FEATURED_PROVIDERS.map((p) => p.id));
	for (const p of getOAuthProviders()) ids.add(p.storeCredentialsAs ?? p.id);
	return [...ids].filter((p) => listAccounts(ctx, p).length > 0 || FEATURED_PROVIDERS.some((f) => f.id === p));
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
			{ value: "__other__", label: "Other OAuth provider…" },
		]);
		if (!provider) return undefined;
		if (provider === "__other__") {
			const others = otherOAuthProviders();
			provider = await pick(
				ctx,
				"Provider",
				others.map((p) => ({ value: p.id, label: p.name, description: p.id })),
			);
			if (!provider) return undefined;
			const info = others.find((p) => p.id === provider);
			return { loginId: provider, provider: info?.storeAs ?? provider };
		}
	}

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
		return { loginId: method, provider: "openai-codex" };
	}
	const info = getOAuthProviders().find((p) => p.id === provider);
	return { loginId: provider, provider: info?.storeCredentialsAs ?? provider };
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
		[r.label, r.email, r.orgName, `${r.provider}#${r.position + 1}`].some((v) => v?.toLowerCase().includes(q)),
	);
}

async function chooseAccount(
	ctx: ExtensionCommandContext,
	title: string,
	opts: { provider?: string; query?: string } = {},
): Promise<AccountRow | undefined> {
	const rows = opts.provider ? listAccounts(ctx, opts.provider) : allAccounts(ctx);
	if (rows.length === 0) {
		ctx.ui.notify("No OAuth accounts stored yet. Use /multi-auth add.", "info");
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

// --------------------------------------------------------------------------
// Actions
// --------------------------------------------------------------------------

export async function handleAdd(ctx: ExtensionCommandContext, requested?: string): Promise<void> {
	const target = await chooseLoginTarget(ctx, requested);
	if (!target) return;

	const before = new Set(listAccounts(ctx, target.provider).map((r) => r.key));
	const outcome = await runLogin(ctx, target.loginId);
	if (outcome.status === "cancelled") {
		ctx.ui.notify("Login cancelled.", "info");
		return;
	}
	if (outcome.status === "error") {
		ctx.ui.notify(`Login failed: ${outcome.message}`, "error");
		return;
	}

	try {
		await ctx.modelRegistry.refreshProvider(target.provider, "online");
	} catch {
		// discovery failures don't undo the login
	}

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
	const count = listAccounts(ctx, target.provider).length;
	ctx.ui.notify(
		`${replaced ? "Refreshed" : "Added"} ${label?.trim() || existingLabel || who} for ${providerLabel(target.provider)} (${count} account(s) total).`,
		"info",
	);
}

export async function handleSwitch(ctx: ExtensionCommandContext, query?: string): Promise<void> {
	const provider = ctx.model?.provider;
	const scoped = provider && listAccounts(ctx, provider).length > 0 ? provider : undefined;
	// A query searches the current model's provider first, then everything.
	const scopedHit = query && scoped ? matchAccounts(listAccounts(ctx, scoped), query) : [];
	const row =
		scopedHit.length === 1
			? scopedHit[0]
			: await chooseAccount(ctx, "Use which account in this session?", {
					provider: query && scopedHit.length === 0 ? undefined : scoped,
					query,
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
	const row = await chooseAccount(ctx, "Default account for new sessions", { query });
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
	const row = await chooseAccount(ctx, "Rename which account?", { query });
	if (!row?.key) return;
	const label = await ctx.ui.input(`Label for ${row.email ?? row.accountId} (empty clears)`, row.label ?? "");
	if (label === undefined) return;
	const state = loadState();
	if (label.trim()) state.labels[row.key] = label.trim();
	else delete state.labels[row.key];
	saveState(state);
	ctx.ui.notify(label.trim() ? `Renamed to ${label.trim()}.` : "Label cleared.", "info");
	updateStatus(ctx);
}

export async function handleRemove(ctx: ExtensionCommandContext, query?: string): Promise<void> {
	const row = await chooseAccount(ctx, "Remove which account?", { query });
	if (!row) return;
	const ok = await ctx.ui.confirm("Remove account", `Log out and delete ${accountTitle(row)} from ${providerLabel(row.provider)}?`);
	if (!ok) return;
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
	try {
		await ctx.modelRegistry.refreshProvider(row.provider, "online");
	} catch {
		// ignore
	}
	ctx.ui.notify(`Removed ${accountTitle(row)}.`, "info");
	updateStatus(ctx);
}

export async function handleList(ctx: ExtensionCommandContext): Promise<void> {
	const rows = allAccounts(ctx);
	if (rows.length === 0) {
		ctx.ui.notify("No OAuth accounts stored yet. Use /multi-auth add.", "info");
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
	lines.push("", "● = serving this session. OMP fails over to other accounts on rate limits.");
	ctx.ui.notify(lines.join("\n"), "info");
}

export async function handleMenu(ctx: ExtensionCommandContext): Promise<void> {
	while (true) {
		const action = await pick(ctx, "Multi-account manager", [
			{ value: "add", label: "Add / re-login account", description: "browser link + paste-back, works over SSH" },
			{ value: "switch", label: "Switch account for this session" },
			{ value: "list", label: "List accounts" },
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

/** Show which account serves the current model's provider. */
export function updateStatus(ctx: ExtensionContext): void {
	if (!ctx.hasUI) return;
	const provider = ctx.model?.provider;
	const rows = provider ? listAccounts(ctx, provider) : [];
	if (rows.length < 2) {
		ctx.ui.setStatus("multi-auth", undefined);
		return;
	}
	const active = rows.find((r) => r.active);
	ctx.ui.setStatus("multi-auth", active ? `acct: ${active.label ?? active.email ?? active.accountId}` : `acct: auto (${rows.length})`);
}

/** Pin each provider's default account onto a session that hasn't picked one yet. */
export function applyDefaults(ctx: ExtensionContext): void {
	const sid = sessionId(ctx);
	if (!sid) return;
	const state = loadState();
	for (const [provider, key] of Object.entries(state.defaults)) {
		const rows = listAccounts(ctx, provider, state);
		if (rows.some((r) => r.active)) continue;
		const target = rows.find((r) => r.key === key);
		if (target) authStorage(ctx).sessions.pin(provider, sid, target.credentialId);
	}
}
