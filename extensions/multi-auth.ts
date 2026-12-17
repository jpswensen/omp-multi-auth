import type { ExtensionAPI, ExtensionCommandContext } from "@oh-my-pi/pi-coding-agent";
import {
	applyDefaults,
	followParent,
	handleAdd,
	handleDefault,
	handleLimits,
	handleList,
	handleMenu,
	handleRemove,
	handleRename,
	handleSwitch,
	updateStatus,
} from "./lib/commands.ts";

const SUBCOMMANDS = ["add", "login", "switch", "use", "list", "limits", "default", "rename", "remove"];
const STATUS_REFRESH_MS = 60_000;

export default function multiAuth(pi: ExtensionAPI) {
	let statusTimer: Timer | undefined;
	pi.on("session_start", (_event, ctx) => {
		// The parent's choice comes first: defaults only fill what it has not chosen.
		followParent(ctx);
		applyDefaults(ctx);
		updateStatus(ctx);
		// Quota changes while idle too (other sessions, window resets).
		if (statusTimer) ctx.clearTimer(statusTimer);
		statusTimer = ctx.setInterval(() => updateStatus(ctx), STATUS_REFRESH_MS);
	});
	pi.on("session_switch", (_event, ctx) => {
		applyDefaults(ctx);
		updateStatus(ctx);
	});
	pi.on("before_agent_start", (_event, ctx) => followParent(ctx));
	pi.on("turn_start", (_event, ctx) => followParent(ctx));
	pi.on("model_select", (_event, ctx) => updateStatus(ctx));
	pi.on("agent_end", (_event, ctx) => updateStatus(ctx));

	pi.registerCommand("multi-auth", {
		description: "Manage multiple Claude / ChatGPT accounts and API keys (headless-friendly login, switch, limits)",
		getArgumentCompletions: (prefix: string) => {
			const hits = SUBCOMMANDS.filter((s) => s.startsWith(prefix));
			return hits.length > 0 ? hits.map((s) => ({ value: s, label: s })) : null;
		},
		handler: async (args: string, ctx: ExtensionCommandContext) => {
			const [sub = "", ...rest] = args.trim().split(/\s+/).filter(Boolean);
			const arg = rest.join(" ") || undefined;
			switch (sub.toLowerCase()) {
				case "add":
				case "login":
				case "new":
					return handleAdd(ctx, arg);
				case "switch":
				case "use":
					return handleSwitch(ctx, arg);
				case "list":
				case "ls":
				case "status":
					return handleList(ctx);
				case "limits":
				case "quota":
				case "usage":
					return handleLimits(ctx, arg);
				case "default":
					return handleDefault(ctx, arg);
				case "rename":
				case "label":
					return handleRename(ctx, arg);
				case "remove":
				case "rm":
				case "logout":
					return handleRemove(ctx, arg);
				default:
					return handleMenu(ctx);
			}
		},
	});
}
