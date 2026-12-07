// Plugin-owned state: friendly labels and per-provider default accounts.
// Credentials themselves live in OMP's native auth store (agent.db); this file
// only remembers what to call each account and which one new sessions prefer.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface AccountIdentity {
	accountId?: string;
	email?: string;
	orgId?: string;
	projectId?: string;
}

export interface MultiAuthState {
	version: 2;
	/** identityKey -> label */
	labels: Record<string, string>;
	/** provider -> identityKey of the account new sessions should start on */
	defaults: Record<string, string>;
}

function agentDir(): string {
	return process.env.PI_CODING_AGENT_DIR || join(homedir(), ".omp", "agent");
}

export function statePath(): string {
	return join(agentDir(), "multi-auth.json");
}

function emptyState(): MultiAuthState {
	return { version: 2, labels: {}, defaults: {} };
}

export function loadState(): MultiAuthState {
	const path = statePath();
	if (!existsSync(path)) return emptyState();
	try {
		const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<MultiAuthState> & { subscriptions?: unknown };
		// v1 files (old plugin: cloned `anthropic-2` providers) carry no usable data.
		if (raw.version !== 2) return emptyState();
		return {
			version: 2,
			labels: raw.labels && typeof raw.labels === "object" ? { ...raw.labels } : {},
			defaults: raw.defaults && typeof raw.defaults === "object" ? { ...raw.defaults } : {},
		};
	} catch {
		return emptyState();
	}
}

export function saveState(state: MultiAuthState): void {
	const path = statePath();
	mkdirSync(dirname(path), { recursive: true });
	const tmp = `${path}.${process.pid}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
	renameSync(tmp, path);
}

/** Stable key for one account within its billing scope (same tuple OMP uses for session pins). */
export function identityKey(provider: string, id: AccountIdentity): string | undefined {
	if (!id.accountId && !id.email) return undefined;
	return [provider, id.accountId ?? "", id.email ?? "", id.orgId ?? "", id.projectId ?? ""].join("|");
}

/** Stable key for a stored API key. A hash, so the state file never holds the secret. */
export function apiKeyIdentity(provider: string, key: string): string {
	return `${provider}|key:${createHash("sha256").update(key).digest("hex").slice(0, 16)}`;
}

/** Enough of a key to tell keys apart (`sk-…a1b2`) without revealing it. */
export function maskApiKey(key: string): string {
	// Real keys run 30+ characters; shorter ones get less shown, so the mask never reveals most of a key.
	if (key.length < 16) return "…";
	const separator = key.search(/[-_]/);
	const prefix = separator > 0 && separator < 6 ? key.slice(0, separator + 1) : "";
	return key.length >= 24 ? `${prefix}…${key.slice(-4)}` : `${prefix}…`;
}
