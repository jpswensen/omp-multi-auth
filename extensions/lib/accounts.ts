// Thin view over OMP's native multi-account credential pool.
import type { ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import type { UsageReportLike } from "./quota.ts";
import { apiKeyIdentity, identityKey, loadState, maskApiKey, type MultiAuthState } from "./store.ts";

/** Providers shown first in pickers; anything else loginable is under "Other". */
export const FEATURED_PROVIDERS: Array<{ id: string; label: string }> = [
	{ id: "anthropic", label: "Claude (Pro/Max subscription)" },
	{ id: "openai-codex", label: "ChatGPT / Codex (Plus/Pro subscription)" },
];

/** Providers offered under "API key". `/multi-auth add <provider>` takes any other provider id too. */
export const API_KEY_PROVIDERS: Array<{ id: string; label: string; placeholder: string }> = [
	{ id: "openai", label: "OpenAI (API key)", placeholder: "sk-..." },
	{ id: "deepseek", label: "DeepSeek", placeholder: "sk-..." },
	{ id: "mistral", label: "Mistral", placeholder: "..." },
	{ id: "groq", label: "Groq", placeholder: "gsk_..." },
	{ id: "xai", label: "xAI (API key)", placeholder: "xai-..." },
	{ id: "google", label: "Google Gemini (API key)", placeholder: "AIza..." },
	{ id: "openrouter", label: "OpenRouter", placeholder: "sk-or-..." },
	{ id: "together", label: "Together AI", placeholder: "..." },
	{ id: "fireworks", label: "Fireworks AI", placeholder: "fw_..." },
	{ id: "cerebras", label: "Cerebras", placeholder: "csk-..." },
	{ id: "moonshot", label: "Moonshot (Kimi)", placeholder: "sk-..." },
	{ id: "zai", label: "Z.AI (GLM)", placeholder: "..." },
	{ id: "minimax", label: "MiniMax (Global)", placeholder: "..." },
	{ id: "minimax-cn", label: "MiniMax (China)", placeholder: "..." },
	{ id: "opencode-go", label: "OpenCode Go", placeholder: "oc_sk_..." },
];

export interface AccountRow {
	provider: string;
	kind: "oauth" | "api_key";
	credentialId: number;
	/** Order among the provider's OAuth accounts, or among its API keys. */
	position: number;
	email?: string;
	accountId?: string;
	orgId?: string;
	orgName?: string;
	projectId?: string;
	/** API keys only; never the key itself. */
	maskedKey?: string;
	active: boolean;
	key?: string;
	label?: string;
	isDefault: boolean;
}

// Minimal structural types so we don't depend on non-exported OMP internals.
interface OAuthAccountSummaryLike {
	position: number;
	credentialId: number;
	accountId?: string;
	email?: string;
	projectId?: string;
	orgId?: string;
	orgName?: string;
	active: boolean;
}

interface StoredCredentialLike {
	id: number;
	provider: string;
	credential: { type: string; key?: unknown };
	disabledCause?: string | null;
}

export interface AuthStorageLike {
	oauth: {
		login(provider: string, ctrl: Record<string, unknown>): Promise<
			{ type: string; email?: string; accountId?: string; orgId?: string; orgName?: string } | undefined
		>;
		accounts(provider: string, sessionId?: string): OAuthAccountSummaryLike[];
	};
	sessions: {
		pin(provider: string, sessionId: string, credentialId: number, options?: { restoredAtMs?: number }): boolean;
		/** Copy one session's account choices onto another; returns how many providers were copied. */
		inherit(sourceSessionId: string, targetSessionId: string): number;
		/** The credential serving the session, API keys included (OMP ≥ 19). */
		sticky?(provider: string, sessionId: string | undefined): { type: string; credentialId?: number } | undefined;
	};
	credentials: {
		reload(): Promise<void>;
		list(provider?: string): StoredCredentialLike[];
		/** Appends a different key; the same key updates its row. */
		upsert(provider: string, credential: { type: "api_key"; key: string; source: "login" }): Promise<unknown>;
		removeById(provider: string, credentialId: number): Promise<boolean>;
	};
	keys: {
		source(provider: string): { kind: string } | undefined;
	};
	usage: {
		reports(options?: {
			provider?: string;
			baseUrlResolver?: (provider: string) => string | undefined;
			signal?: AbortSignal;
		}): Promise<UsageReportLike[] | null>;
		invalidate(provider?: string, signal?: AbortSignal): Promise<void>;
		providerFor(provider: string): unknown;
		/** HTTP status of the row's last rejected usage probe (OMP ≥ 19). */
		authRejection?(provider: string, credentialId: number): number | undefined;
	};
}

export function authStorage(ctx: ExtensionContext): AuthStorageLike {
	// OMP's AuthStorage, typed here by the slice this plugin uses.
	const storage: unknown = ctx.modelRegistry.authStorage;
	return storage as AuthStorageLike;
}

/** Pick up accounts another omp process added or removed. */
export async function reloadCredentials(ctx: ExtensionContext): Promise<void> {
	await authStorage(ctx).credentials.reload();
}

export function sessionId(ctx: ExtensionContext): string | undefined {
	try {
		return ctx.sessionManager.getSessionId();
	} catch {
		return undefined;
	}
}

export function listAccounts(ctx: ExtensionContext, provider: string, state: MultiAuthState = loadState()): AccountRow[] {
	const storage = authStorage(ctx);
	const sid = sessionId(ctx);
	let summaries: OAuthAccountSummaryLike[] = [];
	try {
		summaries = storage.oauth.accounts(provider, sid);
	} catch {
		summaries = [];
	}
	const rows: AccountRow[] = summaries.map((s) => {
		const key = identityKey(provider, s);
		return {
			provider,
			kind: "oauth",
			credentialId: s.credentialId,
			position: s.position,
			email: s.email,
			accountId: s.accountId,
			orgId: s.orgId,
			orgName: s.orgName,
			projectId: s.projectId,
			active: s.active,
			key,
			label: key ? state.labels[key] : undefined,
			isDefault: key !== undefined && state.defaults[provider] === key,
		};
	});

	const keys: Array<{ id: number; secret: string }> = [];
	for (const r of storage.credentials.list(provider)) {
		const secret = r.credential.key;
		if (r.credential.type === "api_key" && !r.disabledCause && typeof secret === "string") keys.push({ id: r.id, secret });
	}
	if (keys.length === 0) return rows;
	const serving = storage.sessions.sticky?.(provider, sid);
	keys.forEach(({ id, secret }, position) => {
		const key = apiKeyIdentity(provider, secret);
		rows.push({
			provider,
			kind: "api_key",
			credentialId: id,
			position,
			maskedKey: maskApiKey(secret),
			active: serving?.type === "api_key" && serving.credentialId === id,
			key,
			label: state.labels[key],
			isDefault: false,
		});
	});
	return rows;
}

/** Every provider that currently has at least one stored OAuth account, featured first. */
export function providersWithAccounts(ctx: ExtensionContext, candidates: string[]): string[] {
	return candidates.filter((p) => listAccounts(ctx, p).length > 0);
}

export function accountTitle(row: AccountRow): string {
	const who =
		row.kind === "api_key" ? `API key ${row.maskedKey}` : (row.email ?? row.accountId ?? `account #${row.position + 1}`);
	return row.label ? `${row.label} (${who})` : who;
}

export function accountDetail(row: AccountRow): string {
	const bits: string[] = [];
	if (row.orgName && row.orgName !== row.email && !row.orgName.endsWith("'s Organization")) bits.push(row.orgName);
	if (row.active) bits.push("active in this session");
	if (row.isDefault) bits.push("default");
	return bits.join(" · ");
}

export function providerLabel(provider: string): string {
	return (
		FEATURED_PROVIDERS.find((p) => p.id === provider)?.label ??
		API_KEY_PROVIDERS.find((p) => p.id === provider)?.label ??
		provider
	);
}
