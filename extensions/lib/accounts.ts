// Thin view over OMP's native multi-account credential pool.
import type { ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { identityKey, loadState, type MultiAuthState } from "./store.ts";

/** Providers shown first in pickers; anything else loginable is under "Other". */
export const FEATURED_PROVIDERS: Array<{ id: string; label: string }> = [
	{ id: "anthropic", label: "Claude (Pro/Max subscription)" },
	{ id: "openai-codex", label: "ChatGPT / Codex (Plus/Pro subscription)" },
];

export interface AccountRow {
	provider: string;
	credentialId: number;
	position: number;
	email?: string;
	accountId?: string;
	orgId?: string;
	orgName?: string;
	projectId?: string;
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

export interface AuthStorageLike {
	oauth: {
		login(provider: string, ctrl: Record<string, unknown>): Promise<
			{ type: string; email?: string; accountId?: string; orgId?: string; orgName?: string } | undefined
		>;
		accounts(provider: string, sessionId?: string): OAuthAccountSummaryLike[];
	};
	sessions: {
		pin(provider: string, sessionId: string, credentialId: number, options?: { restoredAtMs?: number }): boolean;
	};
	credentials: {
		removeById(provider: string, credentialId: number): Promise<boolean>;
		list?(provider?: string): Array<{ id: number; credential: { type: string; [k: string]: unknown } }>;
	};
}

export function authStorage(ctx: ExtensionContext): AuthStorageLike {
	return (ctx.modelRegistry as unknown as { authStorage: AuthStorageLike }).authStorage;
}

export function sessionId(ctx: ExtensionContext): string | undefined {
	try {
		return ctx.sessionManager.getSessionId();
	} catch {
		return undefined;
	}
}

export function listAccounts(ctx: ExtensionContext, provider: string, state: MultiAuthState = loadState()): AccountRow[] {
	let summaries: OAuthAccountSummaryLike[] = [];
	try {
		summaries = authStorage(ctx).oauth.accounts(provider, sessionId(ctx));
	} catch {
		return [];
	}
	return summaries.map((s) => {
		const key = identityKey(provider, s);
		return {
			provider,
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
}

/** Every provider that currently has at least one stored OAuth account, featured first. */
export function providersWithAccounts(ctx: ExtensionContext, candidates: string[]): string[] {
	return candidates.filter((p) => listAccounts(ctx, p).length > 0);
}

export function accountTitle(row: AccountRow): string {
	const who = row.email ?? row.accountId ?? `account #${row.position + 1}`;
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
	return FEATURED_PROVIDERS.find((p) => p.id === provider)?.label ?? provider;
}
