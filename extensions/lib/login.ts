// Headless-friendly OAuth login.
//
// Use the host's extension dialogs instead of its private login component.
// Always offer paste-back alongside the loopback callback so SSH logins work.
import type { ExtensionCommandContext } from "@oh-my-pi/pi-coding-agent";
import { copyToClipboard } from "@oh-my-pi/pi-coding-agent/utils/clipboard";
import { spawn } from "node:child_process";
import { authStorage } from "./accounts.ts";

export interface LoginIdentity {
	type: string;
	email?: string;
	accountId?: string;
	orgId?: string;
	orgName?: string;
}

export type LoginOutcome =
	| { status: "ok"; identity: LoginIdentity | undefined }
	| { status: "cancelled" }
	| { status: "error"; message: string };

const PASTE_PROMPT =
	"Browser on another machine (SSH)? After you approve, the browser lands on a localhost page that fails to load " +
	"— copy that page's FULL URL from the address bar (or the code the page shows) and paste it here:";

export function isRemoteSession(): boolean {
	if (process.env.SSH_CONNECTION || process.env.SSH_TTY || process.env.SSH_CLIENT) return true;
	if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return true;
	return false;
}

/** Open the URL in a local browser when there plausibly is one; never throws. */
function openBrowserBestEffort(url: string): void {
	if (isRemoteSession()) return;
	const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
	try {
		const child = spawn(cmd, [url], { stdio: "ignore", detached: true });
		child.on("error", () => {});
		child.unref();
	} catch {
		// no browser: the URL is on screen and on the clipboard
	}
}

function copyUrl(url: string): void {
	// OSC 52 reaches the clipboard of the machine running your terminal, even over SSH
	// (if the terminal allows it: iTerm2, kitty, WezTerm, Windows Terminal, tmux with set-clipboard on…).
	copyToClipboard(url).catch(() => {});
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function isCancel(error: unknown, signal: AbortSignal): boolean {
	if (signal.aborted) return true;
	const name = (error as { name?: string } | undefined)?.name ?? "";
	return /cancel|abort/i.test(name) || /cancelled|canceled/i.test(errorMessage(error));
}

/** Run `loginProviderId`'s OAuth flow, storing the credential in OMP's pool. */
export async function runLogin(ctx: ExtensionCommandContext, loginProviderId: string): Promise<LoginOutcome> {
	const storage = authStorage(ctx);
	const controller = new AbortController();
	let authUrl = "";
	const ask = async (title: string, placeholder?: string, secret?: boolean, signal?: AbortSignal): Promise<string> => {
		const value = await ctx.ui.input(title, placeholder, { signal: signal ?? controller.signal, secret });
		if (value === undefined) {
			if (!signal?.aborted) controller.abort();
			throw new Error("Login cancelled");
		}
		return value;
	};
	try {
		const identity = await storage.oauth.login(loginProviderId, {
			signal: controller.signal,
			onAuth: (info: { url: string; launchUrl?: string; instructions?: string }) => {
				authUrl = info.url;
				copyUrl(info.url);
				ctx.ui.notify(`Open this URL to sign in:\n${info.url}${info.instructions ? `\n${info.instructions}` : ""}`, "info");
				if (ctx.mode === "tui") openBrowserBestEffort(info.launchUrl ?? info.url);
			},
			onPrompt: (prompt: { message: string; placeholder?: string; secret?: boolean }) =>
				ask(prompt.message, prompt.placeholder, prompt.secret),
			onProgress: (message: string) => ctx.ui.notify(message, "info"),
			onManualCodeInput: (signal?: AbortSignal) =>
				ask(`${authUrl ? `Sign-in URL:\n${authUrl}\n\n` : ""}${PASTE_PROMPT}`, "http://localhost:…/callback?code=…", false, signal),
		});
		return { status: "ok", identity: identity ?? undefined };
	} catch (error) {
		return isCancel(error, controller.signal) ? { status: "cancelled" } : { status: "error", message: errorMessage(error) };
	}
}
